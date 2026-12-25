// The installed app opens with no network (issue #1053, ADR-150, NFR-OFF-01), and a new version reaches the phone within seconds of an
// opening (issue #1541). The build puts this file, after `self.BMS_FILES` (this worker's own build: its id, its files, their
// checksums and the packs holding them) and before push-sw.js, into one script named by its content, which the generated worker imports
// before workbox sets up its own precache (vite.config.ts, offlineFiles). So the fetch listener below runs first and answers what it
// handles on its own (stopImmediatePropagation), and no worker is ever made of two builds.
//
// Each build keeps its own files in a cache of its own, `bms-assets-<build>`: its index.html (checked to be of this build by the mark
// vite.config.ts writes into it), its offline-files.json and every file that list names:
// - an update's install saves every file a staff screen needs before the new worker may take over: an update that cannot save them all
//   fails its install, and the worker already there keeps serving its own complete build. What it did save stays for the next try;
// - a first install fails only without the shell; the rest is saved in the background (a shell that opens beats none);
// - whenever the app asks (every start, back online, a new worker) and after the phone cleared the caches, what is missing is
//   saved again, then the build is marked ready.
// A needed file is copied from another build's cache when it is the same, else taken from its pack (a few files holding all of them),
// else fetched by itself. A navigation never throws: the build's own shell, else the network, else a plain page of this worker's own.

const BMS_FILES = self.BMS_FILES;
// Imported by the worker of a release before #1541, in the seconds in which two releases answer: that worker must not install.
if (!BMS_FILES) throw new Error('this script does not know its build');
const BMS_BUILD = BMS_FILES.build;
const BMS_ASSETS = 'bms-assets-';
const BMS_OWN = BMS_ASSETS + BMS_BUILD;
const BMS_STATUS = 'bms-offline-status';
const BMS_READY_KEY = '/__bms-offline-ready';
/** How many builds before its own the ready mark names. */
const BMS_OLDER_KEPT = 30;
const BMS_ACTIVE_KEY = '/__bms-offline-active';
const BMS_BUILDS_KEY = '/__bms-offline-builds';
const BMS_CONFIG = '/app-config.json';
// A navigation with no saved shell waits this long for the network before the worker's own page (ADR-146's read deadline).
const BMS_NAVIGATION_MS = 6000;
const BMS_CONFIG_MS = 4000;
/** Files fetched one by one: many small answers over one connection (HTTP/2), so a round trip each and not a round trip after another. */
const BMS_SAVE_PARALLEL = 12;
/** Packs at a time: a visit cut short loses only the ones on their way, and an iPhone's worker holds only these in memory. */
const BMS_PACK_PARALLEL = 3;
/** A pack that has not begun to answer by then is given up, and its files are fetched one by one. */
const BMS_PACK_MS = 10000;
/** A pack is taken when it costs at most this many times the data of the files the phone misses from it. */
const BMS_PACK_WORTH = 1.5;
/** What a file fetched by itself costs besides its text: the headers of the question and the answer, compressed. */
const BMS_HEADERS = 300;
/** While a release switches, the old and the new web server both answer: the page is asked for this often, this far apart. */
const BMS_SHELL_TRIES = 6;
const BMS_SHELL_AGAIN_MS = 1500;
/** An earlier build comes back only when the server names it this many times in a row, this far apart: a release really taken back. */
const BMS_BACK_ASKS = 6;
const BMS_BACK_AGAIN_MS = 1000;
const BMS_NOT_PAGES = [/^\/api\//, /^\/healthz/, /^\/readyz/, /^\/version/];

const bmsPause = (ms) => new Promise((done) => setTimeout(done, ms));

/** Every file a staff screen needs, the shell's first, each with its checksum and gzipped size (BMS_FILES.checks has this order). */
const BMS_NEEDED = [...BMS_FILES.shell, ...BMS_FILES.required].map((name, i) => ({ path: `/${name}`, sum: BMS_FILES.checks[i][0], size: BMS_FILES.checks[i][1] }));
const BMS_OPTIONAL = BMS_FILES.optional.map((name) => ({ path: `/${name}` }));

/** fetch with a deadline: past it the answer is abandoned, never aborted, as the app's own client does (ADR-146). */
function bmsFetch(request, ms, options) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new TypeError('no answer in time')), ms);
    fetch(request, options).then(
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

/** Runs `work` on every item, `most` at a time. */
async function bmsEach(items, most, work) {
  const queue = [...items];
  const worker = async () => {
    while (queue.length > 0) await work(queue.shift());
  };
  await Promise.all(Array.from({ length: Math.min(most, queue.length) }, worker));
}

/** Whether these bytes are the file the build made. A file with no checksum (a font, a help picture) is taken as it comes. */
async function bmsIsFile(file, bytes) {
  if (!file.sum || !self.crypto || !self.crypto.subtle) return true;
  const digest = new Uint8Array(await self.crypto.subtle.digest('SHA-256', bytes));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('').startsWith(file.sum);
}

/** The paths a cache holds, with their query. */
async function bmsHeld(cache) {
  return new Set((await cache.keys()).map((request) => {
    const url = new URL(request.url);
    return url.pathname + url.search;
  }));
}

/** Makes room on a full phone: the files of every build but this one and the one in charge. */
async function bmsMakeRoom() {
  const active = await bmsStatus(BMS_ACTIVE_KEY);
  if (!active) return;
  for (const name of await caches.keys()) {
    if (name.startsWith(BMS_ASSETS) && name !== BMS_OWN && name !== BMS_ASSETS + active.build) await caches.delete(name);
  }
}

/**
 * Saves every file `cache` misses and returns how many could not be saved: a copy from another build's cache, else from the packs, else
 * by itself, tried twice. A phone with no room left stops asking for more, since what comes could not be kept.
 */
async function bmsSaveInto(cache, files, packs = []) {
  const held = await bmsHeld(cache);
  let full = false;
  let madeRoom = false;
  const put = async (file, response) => {
    const again = response.clone();
    try {
      await cache.put(file.path, response);
    } catch (e) {
      if (!e || e.name !== 'QuotaExceededError') return false;
      if (!madeRoom) {
        madeRoom = true;
        await bmsMakeRoom();
      }
      try {
        await cache.put(file.path, again);
      } catch (e2) {
        full = true;
        return false;
      }
    }
    held.add(file.path);
    return true;
  };
  const missing = () => files.filter((file) => !held.has(file.path));
  const checked = async (file, response) => (await bmsIsFile(file, file.sum ? await response.clone().arrayBuffer() : null)) && put(file, response);

  if (missing().length > 0) {
    const elsewhere = new Map();
    for (const name of await caches.keys()) {
      if (!name.startsWith(BMS_ASSETS) || name === BMS_OWN) continue;
      const other = await caches.open(name);
      for (const path of await bmsHeld(other)) elsewhere.set(path, other);
    }
    await bmsEach(missing().filter((file) => elsewhere.has(file.path)), BMS_SAVE_PARALLEL, async (file) => {
      try {
        const kept = await elsewhere.get(file.path).match(file.path);
        if (kept) await checked(file, kept);
      } catch (e) {
        // Fetched below instead.
      }
    });
  }

  const wanted = packs.filter(([, size, from, count]) => {
    const parts = BMS_NEEDED.slice(from, from + count).filter((file) => !held.has(file.path));
    return parts.length > 0 && size <= BMS_PACK_WORTH * parts.reduce((sum, file) => sum + file.size + BMS_HEADERS, 0);
  });
  await bmsEach(wanted, BMS_PACK_PARALLEL, async ([name, , from, count]) => {
    if (full) return;
    const giveUp = new AbortController();
    const timer = setTimeout(() => giveUp.abort(), BMS_PACK_MS);
    try {
      // Not kept by the browser as well: its files are what the phone keeps.
      const response = await fetch(`/${name}`, { cache: 'no-store', signal: giveUp.signal });
      clearTimeout(timer);
      if (!bmsKeepable(response, name)) return;
      const texts = JSON.parse(await response.text());
      const encoder = new TextEncoder();
      for (const file of BMS_NEEDED.slice(from, from + count)) {
        if (full) return;
        const text = texts[file.path];
        if (held.has(file.path) || typeof text !== 'string') continue;
        const bytes = encoder.encode(text);
        const type = file.path.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8';
        if (await bmsIsFile(file, bytes)) await put(file, new Response(bytes, { headers: { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff' } }));
      }
    } catch (e) {
      // Cut off, not there or not a pack: its files are fetched one by one below.
    } finally {
      clearTimeout(timer);
    }
  });

  await bmsEach(missing(), BMS_SAVE_PARALLEL, async (file) => {
    // The first time what the browser itself keeps will do (its name holds its content's hash); then only the server's answer.
    for (const cached of ['default', 'reload']) {
      if (full) return;
      try {
        const response = await fetch(file.path, { cache: cached });
        if (bmsKeepable(response, file.path) && (await checked(file, response))) return;
      } catch (e) {
        // Tried once more.
      }
    }
  });
  return missing().length;
}

/** The packs for a phone whose page came from this worker's caches, or from the network and so with the shell's files already. */
const bmsPacks = (pageFromNetwork) => (pageFromNetwork ? BMS_FILES.packs.slice(1) : BMS_FILES.packs);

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

/** Notes this build as the newest one seen, in order, so the worker in charge never removes the files of one still installing. */
async function bmsNoteNewest(builds) {
  if (builds[builds.length - 1] === BMS_BUILD) return;
  await bmsPutStatus(BMS_BUILDS_KEY, [...builds.filter((b) => b !== BMS_BUILD), BMS_BUILD].slice(-10));
}

/**
 * Puts this build's index.html and its list of files into its own cache when they are not there. The page comes from the network, checked
 * to be of this build. False when it could not be had (no network, or the server serves another build now).
 */
async function bmsEnsureShell(cache, tries, madeRoom = false) {
  try {
    if (!(await cache.match('/offline-files.json'))) {
      const { build, shell, required, optional } = BMS_FILES;
      await cache.put('/offline-files.json', new Response(JSON.stringify({ build, shell, required, optional }), { headers: { 'Content-Type': 'application/json' } }));
    }
    if (await cache.match('/index.html')) return true;
    for (let left = tries; left > 0; left--) {
      const page = await fetch('/index.html', { cache: 'no-cache' });
      if (bmsKeepable(page, '/index.html') && (await page.clone().text()).includes(`name="bms-build" content="${BMS_BUILD}"`)) {
        await cache.put('/index.html', page);
        return true;
      }
      if (left > 1) await bmsPause(BMS_SHELL_AGAIN_MS);
    }
    return false;
  } catch (e) {
    if (madeRoom || !e || e.name !== 'QuotaExceededError') return false;
    await bmsMakeRoom();
    return bmsEnsureShell(cache, tries, true);
  }
}

/** Whether every file of the shell, or every needed file, is in this build's cache as it is now, whatever happened to it meanwhile. */
async function bmsComplete(files) {
  const held = await bmsHeld(await caches.open(BMS_OWN));
  return held.has('/index.html') && held.has('/offline-files.json') && files.every((file) => held.has(file.path));
}

/**
 * Whether the server serves this build and no other. Asked before the phone goes back to a build it had before a newer one: a release that
 * was taken back says yes every time, the old web server in its last seconds beside the new one does not.
 */
async function bmsServedAlone() {
  for (let i = 0; i < BMS_BACK_ASKS; i++) {
    if (i > 0) await bmsPause(BMS_BACK_AGAIN_MS);
    const answer = await bmsFetch('/app-build.json', BMS_CONFIG_MS, { cache: 'no-store' });
    if ((await answer.json()).build !== BMS_BUILD) return false;
  }
  return true;
}

// An update's install saves its build's files before it may take over (ADR-150 decision 2). Registered before workbox's own
// install listener; both run, and the install ends when both are done.
self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const updating = Boolean(self.registration.active);
      const builds = (await bmsStatus(BMS_BUILDS_KEY)) || [];
      const active = await bmsStatus(BMS_ACTIVE_KEY);
      const ready = (await bmsStatus(BMS_READY_KEY)) || {};
      const before = [...builds.slice(0, -1), ready.previous, ...(ready.older || [])];
      const goingBack = updating && before.includes(BMS_BUILD) && (!active || active.build !== BMS_BUILD);
      if (goingBack && !(await bmsServedAlone())) throw new Error('an earlier build, and the server names another one too; the build on the phone stays');
      // Before its cache is made, so the worker in charge never finds a cache of a build it does not know.
      await bmsNoteNewest(builds);
      const must = updating ? BMS_NEEDED : BMS_NEEDED.slice(0, BMS_FILES.shell.length);
      // A second round only when files went missing under it: a worker from before #1541 may remove this cache when the network comes back.
      for (let round = 0; round < 2; round++) {
        const cache = await caches.open(BMS_OWN);
        const [page, missing] = await Promise.all([bmsEnsureShell(cache, BMS_SHELL_TRIES), bmsSaveInto(cache, BMS_NEEDED, bmsPacks(!updating))]);
        if (await bmsComplete(must)) return;
        if (!page || missing > 0) break;
      }
      throw new Error('the new build could not be saved whole; what is on the phone stays');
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
async function bmsOfflinePage(url, serverDown = false) {
  const title = serverDown ? 'BMS cannot be reached right now' : 'No internet';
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
<title>${title}</title>
<style>
:root { color-scheme: light dark; }
body { margin: 0; padding: 24px 16px; font: 16px/1.5 system-ui, sans-serif; background: #ffffff; color: #1b1f24; }
main { max-width: 32rem; margin: 0 auto; }
h1 { font-size: 1.5rem; margin: 0 0 8px; }
h2 { font-size: 1.1rem; margin: 24px 0 8px; }
ul { padding-left: 1.2rem; }
a.button { display: inline-block; margin-top: 16px; padding: 12px 20px; border-radius: 28px; background: #0077b6; color: #ffffff; text-decoration: none; font-weight: 600; }
@media (prefers-color-scheme: dark) { body { background: #111418; color: #e8eaed; } }
</style></head>
<body><main>
<h1>${title}</h1>
<p>The app's own files are not on this phone right now (the phone cleared them), so it cannot open until ${serverDown ? 'BMS answers again' : 'the internet is back'}. Nothing you saved is lost.</p>
${savedPart}
<p>${serverDown ? 'Wait a few minutes, then tap Try again.' : 'Turn on mobile data or Wi-Fi, then tap Try again.'} The app then saves itself on this phone again for the next time.</p>
<a class="button" href="${bmsEscape(url)}">Try again</a>
</main></body></html>`;
  return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}

let bmsSaving = null;

/**
 * Saves what is missing of this build (its shell too, after a cleared cache), drops the caches of builds older than the previous one, and
 * marks the build ready for offline once every needed file is saved. Runs once at a time; tells every open page when it is done.
 */
function bmsSaveForOffline(pageFromNetwork = false) {
  if (bmsSaving) return bmsSaving;
  bmsSaving = (async () => {
    await bmsPutStatus(BMS_ACTIVE_KEY, { build: BMS_BUILD });
    const cache = await caches.open(BMS_OWN);
    if (!(await bmsEnsureShell(cache, 1))) {
      // No network, or the server serves another build: then a newer worker is what the phone needs now.
      self.registration.update().catch(() => {});
      return false;
    }
    const missing = await bmsSaveInto(cache, BMS_NEEDED, bmsPacks(pageFromNetwork));
    await bmsSaveInto(cache, BMS_OPTIONAL);
    const ready = await bmsStatus(BMS_READY_KEY);
    // The caches first and the builds noted after them: a build is noted before its cache is made, so none is found here unknown.
    const names = await caches.keys();
    const builds = (await bmsStatus(BMS_BUILDS_KEY)) || [];
    // Kept: this build, the one saved before it (an open page may still run it until its safe moment, ADR-088) and every build seen
    // after this one: a newer worker is installing now, or was cut short and goes on from there at the next visit. Anything older goes.
    const keep = new Set([BMS_BUILD, ...builds.slice(builds.indexOf(BMS_BUILD) + 1)]);
    const previous = ready && ready.build !== BMS_BUILD ? ready.build : ready && ready.previous;
    if (previous) keep.add(previous);
    for (const name of names) {
      if (name.startsWith(BMS_ASSETS) && !keep.has(name.slice(BMS_ASSETS.length))) await caches.delete(name);
    }
    if (missing > 0) return false;
    const savedAt = ready && ready.build === BMS_BUILD ? ready.savedAt : new Date().toISOString();
    // Every build this phone had before, newest first, so a page that slept through several releases still knows itself as old (#1519).
    const older = (ready && ready.older) || (ready && ready.previous ? [ready.previous] : []);
    const replaced = [...new Set([previous, ...older])].filter((build) => build && build !== BMS_BUILD).slice(0, BMS_OLDER_KEPT);
    await bmsPutStatus(BMS_READY_KEY, { build: BMS_BUILD, savedAt, previous: previous || null, older: replaced });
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

async function bmsNavigate(event) {
  try {
    const shell = await (await caches.open(BMS_OWN)).match('/index.html');
    if (shell) return shell;
  } catch (e) {
    // The cache could not be read; the network or the worker's own page answers instead.
  }
  try {
    const page = await bmsFetch(event.request, BMS_NAVIGATION_MS);
    // The phone cleared the caches: this start, with the network, saves the app again.
    if (bmsKeepable(page, '/index.html')) event.waitUntil(bmsSaveForOffline(true));
    // A gateway's error page while the server is down (ADR-222) opens nothing: the worker's own page says what is saved.
    if (page.status >= 502) return bmsOfflinePage(event.request.url, true);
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
    // The server is down and Cloudflare answers for it (ADR-222): the copy kept stands in, as with no network.
    if (!bmsKeepable(response, BMS_CONFIG)) throw new TypeError('not our answer');
    const copy = response.clone();
    caches
      .open(BMS_STATUS)
      .then((cache) => cache.put(BMS_CONFIG, copy))
      .catch(() => {});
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
  // Installed while the worker before it was busy, Chrome may leave this one waiting for minutes (issue #1519): the page asks again.
  if (event.data && event.data.type === 'BMS_TAKE_OVER') event.waitUntil(self.skipWaiting());
  // The page asks before it says a new version is ready (issue #1541): another worker of the build it already shows is none.
  if (event.data && event.data.type === 'BMS_WHICH_BUILD' && event.ports[0]) event.ports[0].postMessage(BMS_BUILD);
});

// A newly active worker says which build is active and saves what is missing. Not inside the activate event's waitUntil: the
// page's requests wait for activation to finish. An update saved everything during its install already; after a first install
// every open page also asks (frontend/src/offline/ready.tsx), which keeps the worker alive for it.
self.addEventListener('activate', () => {
  bmsSaveForOffline();
});

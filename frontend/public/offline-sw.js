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
//   saved again, then the build is marked ready;
// - what no staff screen needs (fonts, help pictures, the operator's and members' areas) comes last, when the page says that its own screen
//   is there and quiet (BMS_SAVE_THE_REST): on slow internet it held up the first figures of a new version (issue #1622).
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
/** Files no staff screen needs, at a time: few, since the person works meanwhile. */
const BMS_REST_PARALLEL = 2;
/** Packs at a time: a visit cut short loses only the ones on their way, and an iPhone's worker holds only these in memory. */
const BMS_PACK_PARALLEL = 3;
/** A file being saved is given up once nothing at all has come for this long, for it or for any file asked for beside it (bmsWhole). */
const BMS_SILENCE_MS = 10000;
/** A file that got only silence is asked for this many times in all, whatever failed between, before the line counts as dead and the saving ends, to start again later. */
const BMS_SILENCES = 6;
/**
 * So many requests refused by the server, or failed at once, with no good answer between them, and a saving stops asking for its list (issue #1705).
 * More than the packs and BMS_SAVE_PARALLEL together, so that by then some file has had both its tries.
 */
const BMS_REFUSALS = 20;
/** Then one file is asked for after each of these pauses, so many times: 30 seconds in all, for a server that is only being restarted. */
const BMS_AWAY_MS = 3000;
const BMS_AWAY_ASKS = 10;
/** So many such waits in one saving: a server that answers one question and refuses the next twenty would else be asked for ever (issue #1722). */
const BMS_AWAY_WAITS = 5;
/** These answers say that this one file is not there, and nothing of the server. */
const BMS_GONE = [404, 410];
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
/** Questions in all for that: on a weak line some get no answer, which says nothing about the build. */
const BMS_BACK_TRIES = 15;
/** How long another worker of this phone may take to say its build; one from before #1541 never does. */
const BMS_WHICH_MS = 1500;
/** A file the page asks for that did not come, or came broken, is asked for again after these. */
const BMS_AGAIN_MS = [300, 1000];
/** What is saved on the phone is waited for this long; then the network is asked too, for a storage that hangs never answers (issue #1747). */
const BMS_KEPT_MS = 3000;
/** How much longer the storage has once the server gave nothing good: then there is nothing better to wait for. As long may the line be silent. */
const BMS_LATE_MS = 30000;
/** The end of every wait for both, so no page stays without an answer while the storage says nothing. A big file on the slowest line takes less. */
const BMS_END_MS = 180000;
/** How long the worker stands aside once a page said that files do not come through it, and how long it looks for what it holds. */
const BMS_ASIDE_MS = 600000;
const BMS_ASIDE_LOOK_MS = 1000;
const BMS_NOT_PAGES = [/^\/api\//, /^\/healthz/, /^\/readyz/, /^\/version/, /^\/robots\.txt$/];

const bmsPause = (ms) => new Promise((done) => setTimeout(done, ms));

/** What `work` finds on the phone; undefined when it fails or `ms` pass. It goes on, so it can be asked again. */
function bmsInTime(work, ms = BMS_KEPT_MS) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    work.then((found) => resolve(found), () => resolve()).then(() => clearTimeout(timer));
  });
}

/** What starts the wait over for each file on its way now, and what does so for all of them: something came. */
const bmsWaits = new Set();
const bmsHeard = () => bmsWaits.forEach((again) => again());

/**
 * The whole body of an answer, read from a copy. It throws when the body breaks off, or when nothing at all came for `phone.silence`, for it or for any
 * file beside it: on a slow line one body waits for the other (bmsWhole). Once the phone has `nothing` better to give, only the browser ends it.
 */
async function bmsRead(response, phone) {
  const copy = response.clone();
  if (!copy.body) return new Uint8Array();
  const reader = copy.body.getReader();
  const pieces = [];
  let timer = 0;
  let giveUp;
  const silence = new Promise((_, no) => (giveUp = no));
  silence.catch(() => {});
  const wait = () => {
    clearTimeout(timer);
    timer = setTimeout(() => (phone.nothing ? wait() : giveUp(new TypeError('the line is silent'))), phone.silence);
  };
  bmsWaits.add(wait);
  wait();
  try {
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), silence]);
      bmsHeard();
      if (done) break;
      pieces.push(value);
    }
  } catch (e) {
    // Both, or the request goes on beside the next one.
    reader.cancel().catch(() => {});
    bmsDrop(response);
    throw e;
  } finally {
    clearTimeout(timer);
    bmsWaits.delete(wait);
  }
  const whole = new Uint8Array(pieces.reduce((sum, piece) => sum + piece.length, 0));
  let at = 0;
  for (const piece of pieces) {
    whole.set(piece, at);
    at += piece.length;
  }
  return whole;
}

/**
 * The first good answer of the two: what `looking` finds on the phone, and what the server gives, which `ask` asks only after BMS_KEPT_MS, or at once
 * and before the phone's own when that is not wanted (`fresh`). An answer that is not `good`, is not whole, or does not come never goes before a saved
 * file that may still be found: it waits for the storage. Once the phone has `nothing` to give, the server's answer is taken whatever it is and however
 * long it takes, and one that was bad before that is asked for once more: nothing better can come, so nobody gives up here.
 * Gives `kept`, or the server's `response`, or the `error`; `cleared`: the phone said that it holds nothing.
 */
async function bmsFirstGood(looking, ask, good, fresh = false) {
  const phone = { nothing: false, silence: BMS_LATE_MS };
  let here = null;
  const found = looking.then(
    (kept) => {
      phone.nothing = !kept;
      // Here, though the server's own copy is wanted first (`fresh`): a silent line need not hold it back for long. The waits on their way begin anew.
      if (kept) {
        phone.silence = BMS_SILENCE_MS;
        bmsHeard();
        here = { kept, cleared: false };
      }
      return here || { kept, cleared: true };
    },
    () => {
      phone.nothing = true;
      return {};
    },
  );
  const asked = () => ask(phone).then((response) => ({ response }), (error) => ({ error }));
  const early = fresh ? undefined : await bmsInTime(found);
  if (early) return early.kept ? early : { ...(await asked()), ...early };
  const answer = asked();
  let judged = false;
  const server = answer
    .then(async (came) => {
      try {
        return { ...came, isGood: Boolean(came.response) && (await good(came.response, phone)) };
      } catch (error) {
        return { error, isGood: false };
      }
    })
    .finally(() => (judged = true));
  const fromPhone = found.then(async (had) => {
    if (had.kept && !fresh) return had;
    const before = judged || !fresh;
    const came = await server;
    if (came.isGood) return came;
    if (had.kept) return had;
    if (!before) return { ...came, ...had };
    bmsDrop(came.response);
    return { ...(await asked()), ...had };
  });
  const unlessPhone = (end) => (phone.nothing ? fromPhone : end);
  const first = await Promise.race([
    fromPhone,
    server.then((came) => (came.isGood ? came : bmsPause(BMS_LATE_MS).then(() => unlessPhone(came)))),
    // Not even the first word of an answer came: a kept file is better than an error, also when the server's own was asked for.
    bmsPause(BMS_END_MS).then(() => here || unlessPhone({ error: new TypeError('no answer in time') })),
  ]);
  if (first.kept || !first.response) answer.then(({ response }) => bmsDrop(response));
  return first;
}

/** Every file a staff screen needs, the shell's first, each with its checksum and gzipped size (BMS_FILES.checks has this order). */
const BMS_NEEDED = [...BMS_FILES.shell, ...BMS_FILES.required].map((name, i) => ({ path: `/${name}`, sum: BMS_FILES.checks[i][0], size: BMS_FILES.checks[i][1] }));
const BMS_OPTIONAL = BMS_FILES.optional.map((name) => ({ path: `/${name}` }));

/**
 * Lets go of an answer nobody will read (issue #1687). While a worker installs, Chrome lets three of its requests run at a time, and an answer
 * whose body is never read keeps its place for good: after three failed answers the update asked for nothing any more, internet or not.
 */
function bmsDrop(response) {
  try {
    if (response && response.body) response.body.cancel().catch(() => {});
  } catch (e) {
    // Nothing left to let go of.
  }
}

/** fetch with a deadline: past it the answer is abandoned, never aborted, as the app's own client does (ADR-146). */
function bmsFetch(request, ms, options) {
  return new Promise((resolve, reject) => {
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      reject(Object.assign(new TypeError('no answer in time'), { late }));
    }, ms);
    fetch(request, options).then(
      (response) => {
        clearTimeout(timer);
        bmsHeard();
        if (late) bmsDrop(response);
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
 * A file with its whole body here, or null when the answer is not worth keeping. It rejects when the request fails or the server refuses it, with an AbortError when it
 * was given up: a request on a dead line may never end by itself, and three of them would stop an install in Chrome (bmsDrop, issue #1687).
 * Only silence ends it, never a slow line: whatever comes, for any file, starts every wait over, since the browser itself may hold a request
 * back until those before it are done. With `ms` the whole answer has that long and no more, whatever comes for other files. `each` takes the body piece by piece, for a big one that is not to be kept as it is.
 */
async function bmsWhole(path, cache, { each, ms } = {}) {
  const giveUp = new AbortController();
  let timer = 0;
  const wait = () => {
    clearTimeout(timer);
    timer = setTimeout(() => giveUp.abort(), ms || BMS_SILENCE_MS);
  };
  if (!ms) bmsWaits.add(wait);
  wait();
  try {
    const response = await fetch(path, { cache, signal: giveUp.signal });
    bmsHeard();
    if (!bmsKeepable(response, path)) {
      bmsDrop(response);
      if (!response.ok && !BMS_GONE.includes(response.status)) throw new TypeError(`refused: ${response.status}`);
      return null;
    }
    const whole = each ? response : response.clone();
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      bmsHeard();
      if (done) return whole;
      if (each) each(value);
    }
  } finally {
    clearTimeout(timer);
    bmsWaits.delete(wait);
  }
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

/** The build of another worker of this phone, asked of the worker itself; empty when it does not say. */
function bmsBuildOf(worker) {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    const end = (build) => {
      clearTimeout(timer);
      port1.close();
      resolve(build);
    };
    const timer = setTimeout(() => end(''), BMS_WHICH_MS);
    port1.onmessage = (event) => end(typeof event.data === 'string' ? event.data : '');
    try {
      worker.postMessage({ type: 'BMS_WHICH_BUILD' }, [port2]);
    } catch (e) {
      end('');
    }
  });
}

/**
 * Makes room on a full phone for the build that is installing: the files of every build go but its own, the one in charge and one that
 * is installed and waits to take over. Those two say themselves which build they are: a note in a cache may be old, since a full phone
 * refuses notes too. When one of them does not say, nothing goes and the install fails.
 */
async function bmsMakeRoom() {
  const { active, waiting } = self.registration;
  const inUse = await Promise.all([active, waiting].filter(Boolean).map(bmsBuildOf));
  if (inUse.includes('')) return;
  const keep = new Set([BMS_BUILD, ...inUse]);
  for (const name of await caches.keys()) {
    if (name.startsWith(BMS_ASSETS) && !keep.has(name.slice(BMS_ASSETS.length))) await caches.delete(name);
  }
}

/**
 * Puts an answer into a cache. When the phone is full, `room` makes room and it is tried once more. Only an install has a `room`: the
 * worker in charge takes nothing away for its own files, since what it would find is the update that is to replace it.
 */
async function bmsPut(cache, path, response, room) {
  const again = room ? response.clone() : null;
  try {
    await cache.put(path, response);
  } catch (e) {
    if (!room || !e || e.name !== 'QuotaExceededError') throw e;
    await room();
    await cache.put(path, again);
  }
}

/**
 * Saves every file `cache` misses and returns how many could not be saved: a copy from another build's cache, else from the packs, else
 * by itself, tried twice, `most` at a time (0: only the copies). A phone with no room left stops asking for more, since what comes could not be
 * kept. One whose server only refuses (BMS_REFUSALS) waits, asks for one file now and then, and goes on with the rest once that came, or ends.
 * `room` as in bmsPut.
 */
async function bmsSaveInto(cache, files, packs, room, most = BMS_SAVE_PARALLEL) {
  const held = await bmsHeld(cache);
  let full = false;
  // In a row: one good answer sets it back.
  let refused = 0;
  const ask = async (path, cached, options) => {
    try {
      const response = await bmsWhole(path, cached, options);
      if (response) refused = 0;
      return response;
    } catch (e) {
      if (!e || e.name !== 'AbortError') refused += 1;
      throw e;
    }
  };
  const put = async (file, response) => {
    try {
      await bmsPut(cache, file.path, response, room);
    } catch (e) {
      if (e && e.name === 'QuotaExceededError') full = true;
      return false;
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
    if (full || refused >= BMS_REFUSALS) return;
    try {
      const decoder = new TextDecoder();
      let pack = '';
      // Not kept by the browser as well: its files are what the phone keeps.
      const came = await ask(`/${name}`, 'no-store', { each: (piece) => (pack += decoder.decode(piece, { stream: true })) });
      if (!came) return;
      const texts = JSON.parse(pack + decoder.decode());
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
      // Cut off, silent or not a pack: its files are fetched one by one below.
    }
  });

  let dead = false;
  let away = false;
  let cameBack = false;
  let looking = null;
  let waits = 0;
  /** One question at a time for all, until the server answers one, also that a file is gone; `away` when it does not. */
  const lookForServer = async () => {
    for (let asks = 0; asks < BMS_AWAY_ASKS && !full && !dead; asks++) {
      // Not the same on every phone.
      await bmsPause(BMS_AWAY_MS * (0.8 + Math.random() * 0.4));
      const left = missing();
      if (left.length === 0) return;
      const file = left[asks % left.length];
      try {
        const response = await bmsWhole(file.path, 'reload');
        if (response) await checked(file, response);
        refused = 0;
        cameBack = true;
        return;
      } catch (e) {
        // Its silence took as long as three more pauses.
        if (e && e.name === 'AbortError') asks += 3;
      }
    }
    away = true;
  };
  const over = async () => {
    if (refused >= BMS_REFUSALS && !full && !dead && !away) {
      if (!looking && ++waits > BMS_AWAY_WAITS) away = true;
      else await (looking = looking || lookForServer().finally(() => (looking = null)));
    }
    return full || dead || away;
  };
  // Once more for the files that were refused while the server was away. Each round but the first follows a wait, so there are few.
  do {
    cameBack = false;
    await bmsEach(missing(), most, async (file) => {
      let silences = 0;
      // The first time what the browser itself keeps will do (its name holds its content's hash); then only the server's answer.
      for (const cached of ['default', 'reload']) {
        for (let again = true; again; ) {
          if ((await over()) || held.has(file.path)) return;
          again = false;
          try {
            const response = await ask(file.path, cached);
            if (response && (await checked(file, response))) return;
          } catch (e) {
            // Silence says nothing about the file, so it uses up neither try: the line may come back.
            if (!e || e.name !== 'AbortError') continue;
            silences += 1;
            again = silences < BMS_SILENCES;
            dead = dead || !again;
          }
        }
      }
    });
  } while (cameBack && !full && !dead && !away && missing().length > 0);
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

async function bmsPutStatus(key, value, room) {
  await bmsPut(await caches.open(BMS_STATUS), key, new Response(JSON.stringify(value)), room);
}

/** Notes this build as the newest one seen, in order, so the worker in charge never removes the files of one still installing. */
async function bmsNoteNewest(builds, room) {
  if (builds[builds.length - 1] === BMS_BUILD) return;
  await bmsPutStatus(BMS_BUILDS_KEY, [...builds.filter((b) => b !== BMS_BUILD), BMS_BUILD].slice(-10), room);
}

/**
 * Puts this build's index.html and its list of files into its own cache when they are not there. The page comes from the network, checked
 * to be of this build. False when it could not be had (no network, no room, or the server serves another build now).
 */
async function bmsEnsureShell(cache, tries, room) {
  try {
    if (!(await cache.match('/offline-files.json'))) {
      const { build, shell, required, optional } = BMS_FILES;
      const list = new Response(JSON.stringify({ build, shell, required, optional }), { headers: { 'Content-Type': 'application/json' } });
      await bmsPut(cache, '/offline-files.json', list, room);
    }
    if (await cache.match('/index.html')) return true;
    for (let left = tries; left > 0; left--) {
      // One request lost on a weak line is asked again, like the page of another build.
      const page = await bmsWhole('/index.html', 'no-cache').catch(() => null);
      const text = page ? await page.clone().text() : '';
      if (text.includes(`name="bms-build" content="${BMS_BUILD}"`)) {
        await bmsPut(cache, '/index.html', page, room);
        return true;
      }
      if (left > 1) await bmsPause(BMS_SHELL_AGAIN_MS);
    }
    return false;
  } catch (e) {
    return false;
  }
}

/** Whether every file of the shell, or every needed file, is in this build's cache as it is now, whatever happened to it meanwhile. */
async function bmsComplete(files) {
  const held = await bmsHeld(await caches.open(BMS_OWN));
  return held.has('/index.html') && held.has('/offline-files.json') && files.every((file) => held.has(file.path));
}

/**
 * Whether the server serves this build and no other. Asked before the phone goes back to a build it had before a newer one: a release that
 * was taken back names it every time, while the old web server in its last seconds beside the new one answers only some of the questions.
 * An answer that names another build ends it; one that does not come is asked for again.
 */
async function bmsServedAlone() {
  let named = 0;
  for (let i = 0; i < BMS_BACK_TRIES; i++) {
    if (i > 0) await bmsPause(BMS_BACK_AGAIN_MS);
    let build;
    try {
      const answer = await bmsWhole('/app-build.json', 'no-store', { ms: BMS_CONFIG_MS });
      build = answer ? (await answer.json()).build : undefined;
    } catch (e) {
      // Asked again.
    }
    if (typeof build !== 'string') continue;
    if (build !== BMS_BUILD) return false;
    named += 1;
    if (named === BMS_BACK_ASKS) return true;
  }
  return false;
}

// An update's install saves its build's files before it may take over (ADR-150 decision 2). Registered before workbox's own
// install listener; both run, and the install ends when both are done.
self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const updating = Boolean(self.registration.active);
      const builds = (await bmsStatus(BMS_BUILDS_KEY)) || [];
      const ready = (await bmsStatus(BMS_READY_KEY)) || {};
      const before = [...builds.slice(0, -1), ready.previous, ...(ready.older || [])];
      const goingBack = updating && before.includes(BMS_BUILD) && (await bmsBuildOf(self.registration.active)) !== BMS_BUILD;
      if (goingBack && !(await bmsServedAlone())) throw new Error('an earlier build, and the server names another one too; the build on the phone stays');
      // Before its cache is made, so the worker in charge never finds a cache of a build it does not know.
      let made = null;
      const room = () => (made = made || bmsMakeRoom());
      await bmsNoteNewest(builds, room);
      const must = updating ? BMS_NEEDED : BMS_NEEDED.slice(0, BMS_FILES.shell.length);
      // A second round only when files went missing under it: a worker from before #1541 may remove this cache when the network comes back.
      for (let round = 0; round < 2; round++) {
        const cache = await caches.open(BMS_OWN);
        const [page, missing] = await Promise.all([bmsEnsureShell(cache, BMS_SHELL_TRIES, room), bmsSaveInto(cache, BMS_NEEDED, bmsPacks(!updating), room)]);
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

const BMS_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** A moment as "5 Sep, 14:05" on the business's clock, with the app's own word for the month: a browser's British words say "Sept" (issue #1699). */
function bmsWhen(iso, zone) {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  const words = (timeZone) => {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone, day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at);
    const of = (type) => parts.find((part) => part.type === type).value;
    return `${Number(of('day'))} ${BMS_MONTHS[Number(of('month')) - 1]}, ${of('hour')}:${of('minute')}`;
  };
  try {
    return words(zone || 'Africa/Kampala');
  } catch (e) {
    return words('Africa/Kampala');
  }
}

/** Whether our own server answers now, for the words of the worker's own page. */
async function bmsServerAnswers() {
  const answer = await bmsInTime(fetch('/healthz', { cache: 'no-store' }));
  bmsDrop(answer);
  return bmsKeepable(answer, '/healthz');
}

/**
 * The worker's own page when neither the saved shell nor the network can open the app: plain words, no script. It says only what is known (#1750):
 * that there is no internet when the phone says so, that the internet works when the server has just answered, and that the phone cleared the
 * app's files when its storage said that it holds none (`cleared`). Nothing happens on it by itself, so it never says to wait for it.
 */
async function bmsOfflinePage(url, { serverDown = false, cleared = false, silent = false } = {}) {
  const offline = Boolean(self.navigator && self.navigator.onLine === false);
  const [saved, works] = await Promise.all([bmsInTime(bmsSaved()), !serverDown && !offline && !silent && bmsServerAnswers()]);
  const gone = cleared && (serverDown || offline);
  const title = serverDown ? 'BMS cannot be reached right now' : offline ? 'No internet' : 'The app did not open';
  const words = gone
    ? `The app's own files are not on this phone right now (the phone cleared them), so it cannot open until ${serverDown ? 'BMS answers again' : 'the internet is back'}. Nothing you saved is lost.`
    : works
      ? 'This page did not open, but the internet works. Tap Try again.'
      : serverDown
        ? 'The app did not open. Wait a few minutes, then tap Open again.'
        : offline
          ? 'The app did not open. Turn on mobile data or Wi-Fi, then tap Open again.'
          : 'Tap Open again.'; // The title says the rest.
  const todo = `${serverDown ? 'Wait a few minutes, then tap Try again.' : 'Turn on mobile data or Wi-Fi, then tap Try again.'} The app then saves itself on this phone again for the next time.`;
  const lines = [];
  if (saved && saved.profile) {
    const me = saved.profile;
    lines.push(`Signed in: ${bmsEscape(me.full_name || 'you')}`);
    const shop = Array.isArray(me.branches) ? me.branches.find((b) => b && b.id === me.default_branch_id) : null;
    if (shop && shop.name) lines.push(`Shop: ${bmsEscape(shop.name)}`);
    if (saved.catalogue && saved.catalogue.pricesAsOf) lines.push(`Items and prices saved ${bmsEscape(bmsWhen(saved.catalogue.pricesAsOf, me.tenant_timezone))}`);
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
      : saved === undefined
        ? '' // The storage did not say.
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
<p>${words}</p>
${savedPart}
${gone ? `<p>${todo}</p>` : ''}
<a class="button" href="${bmsEscape(url)}">${gone || works ? 'Try again' : 'Open again'}</a>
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
    const noteActive = () => bmsPutStatus(BMS_ACTIVE_KEY, { build: BMS_BUILD }).then(() => true, () => false);
    const noted = await noteActive();
    const cache = await caches.open(BMS_OWN);
    if (!(await bmsEnsureShell(cache, 2))) {
      // No network, or the server serves another build: then a newer worker is what the phone needs now.
      self.registration.update().catch(() => {});
      return false;
    }
    const missing = await bmsSaveInto(cache, BMS_NEEDED, bmsPacks(pageFromNetwork));
    const ready = await bmsStatus(BMS_READY_KEY);
    // The caches first and the builds noted after them: a build is noted before its cache is made, so none is found here unknown.
    const names = await caches.keys();
    const builds = (await bmsStatus(BMS_BUILDS_KEY)) || [];
    // Kept: this build, the one saved before it (an open page may still run it until its safe moment, ADR-088) and every build seen
    // after this one: a newer worker is installing now, or was cut short and goes on from there at the next visit. Anything older goes.
    const keep = new Set([BMS_BUILD, ...builds.slice(builds.indexOf(BMS_BUILD) + 1)]);
    const previous = ready && ready.build !== BMS_BUILD ? ready.build : ready && ready.previous;
    if (previous) keep.add(previous);
    const going = names.filter((name) => name.startsWith(BMS_ASSETS) && !keep.has(name.slice(BMS_ASSETS.length)));
    // What a cache about to go holds of the fonts and help pictures is copied first, which costs no data (issue #1623): the build between may
    // have been closed before it had them, and they would be fetched again, and missing offline until then. 0: nothing is fetched here.
    if (going.length > 0) await bmsSaveInto(cache, BMS_OPTIONAL, [], undefined, 0);
    for (const name of going) await caches.delete(name);
    // A full phone refused the note at first; the tidying above may have made room for it.
    if (!noted && !(await noteActive())) return false;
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

let bmsRest = null;

/** Saves what no staff screen needs, after what they do need. Runs once at a time. */
function bmsSaveTheRest() {
  bmsRest = bmsRest || bmsSaveForOffline()
    .then(async (ok) => ok && bmsSaveInto(await caches.open(BMS_OWN), BMS_OPTIONAL, [], undefined, BMS_REST_PARALLEL))
    .catch(() => {})
    .then(() => (bmsRest = null));
  return bmsRest;
}

async function bmsNavigate(event) {
  const looking = caches.open(BMS_OWN).then((own) => own.match('/index.html'));
  // Whole, and with the mark that vite.config.ts writes into the page of every build: a page of somebody else's, as from a network with a sign-in
  // page of its own, never goes before the saved one.
  const isOurs = async (page, phone) => bmsKeepable(page, '/index.html') && new TextDecoder().decode(await bmsRead(page, phone)).includes('<meta name="bms-build" content="');
  const { kept, cleared, response, error } = await bmsFirstGood(looking, () => bmsFetch(event.request, BMS_NAVIGATION_MS), isOurs);
  if (kept) return kept;
  // A line that was silent all this time is not asked whether the server answers.
  if (error) return bmsOfflinePage(event.request.url, { cleared, silent: error.late });
  if (bmsKeepable(response, '/index.html')) {
    try {
      await bmsRead(response, { nothing: true, silence: BMS_LATE_MS });
    } catch (e) {
      return bmsOfflinePage(event.request.url, { cleared });
    }
    // The phone cleared the caches: this start, with the network, saves the app again.
    event.waitUntil(bmsSaveForOffline(true));
  }
  // A gateway's error page while the server is down (ADR-222) opens nothing: the worker's own page says what is saved.
  if (response.status >= 502) {
    bmsDrop(response);
    return bmsOfflinePage(event.request.url, { serverDown: true, cleared });
  }
  return response;
}

/**
 * A file from the server, asked for again when it does not come or comes broken (issue #1670), past the browser's own cache, whose bad copy would
 * else be answered every time: a page whose module failed once may never ask again. A 404 is an answer. `fresh`: past that cache at once, and
 * once, since the page itself asks again. `phone`: as in bmsRead.
 */
async function bmsFromServer(request, file, fresh, phone) {
  for (let tried = 0; ; tried++) {
    const last = fresh || tried === BMS_AGAIN_MS.length || (self.navigator && self.navigator.onLine === false);
    try {
      const response = await fetch(request, fresh || tried > 0 ? { cache: 'reload' } : {});
      bmsHeard();
      if (response.status === 404 || !file.path.startsWith('/assets/')) return response;
      // Read whole the last time too: one that stops half way is an error then, unless the phone holds nothing: then only the browser ends it (bmsRead).
      if (bmsKeepable(response, file.path) && ((await bmsIsFile(file, await bmsRead(response, phone))) || last)) return response;
      if (last) return response;
      bmsDrop(response);
    } catch (e) {
      if (last) throw e;
    }
    await bmsPause(BMS_AGAIN_MS[tried]);
  }
}

/**
 * A file of the build, cache first: this build's own copy, else any cache, else the network, kept for next time. A page whose screen did not
 * open asks for the server's copy (`Bms-Fresh`, frontend/src/app/screen-files.ts), which takes the place of the one kept here.
 */
async function bmsAsset(request) {
  const path = new URL(request.url).pathname;
  const fresh = Boolean(request.headers && request.headers.get('Bms-Fresh'));
  let own = null;
  const looking = (async () => {
    own = await caches.open(BMS_OWN);
    const ways = { ignoreSearch: true, ignoreVary: true };
    return (await own.match(request, ways)) || caches.match(request, ways);
  })();
  const file = BMS_NEEDED.find((needed) => needed.path === path) || { path };
  const good = async (answer, phone) => bmsKeepable(answer, path) && bmsIsFile(file, await bmsRead(answer, phone));
  const { kept, response, error } = await bmsFirstGood(looking, (phone) => bmsFromServer(request, file, fresh, phone), good, fresh);
  if (kept) return kept;
  if (error) throw error;
  if (own && path.startsWith('/assets/') && bmsKeepable(response, path)) {
    const copy = response.clone();
    // A file staff screens need is kept only when it is the one the build made; a later save counts what is here as saved.
    const keep = async () => (await bmsIsFile(file, await copy.clone().arrayBuffer())) && own.put(request, copy);
    keep().catch(() => {});
  }
  return response;
}

/** The host configuration (ADR-018), network first, else the copy kept from the last answer. */
async function bmsConfig(request) {
  try {
    const response = await bmsFetch(request, BMS_CONFIG_MS);
    // The server is down and Cloudflare answers for it (ADR-222): the copy kept stands in, as with no network.
    if (!bmsKeepable(response, BMS_CONFIG)) {
      bmsDrop(response);
      throw new TypeError('not our answer');
    }
    const copy = response.clone();
    caches
      .open(BMS_STATUS)
      .then((cache) => cache.put(BMS_CONFIG, copy))
      .catch(() => {});
    return response;
  } catch (e) {
    const kept = await bmsInTime(caches.match(BMS_CONFIG, { cacheName: BMS_STATUS }), BMS_LATE_MS);
    if (kept) return kept;
    throw e;
  }
}

let bmsAsideUntil = 0;
/** What this worker goes on answering while it stands aside. */
let bmsAnswers = new Set();

/**
 * Files did not come through this worker although the server answers (issue #1747): for a while, or until it is started anew, the browser gets
 * them itself. The worker still answers what it holds, so a start without the internet opens as before, but not `lost`, which the page asked for in vain.
 * With a storage that hangs it holds nothing. The registration, with its push notices, and all that is saved stay.
 */
async function bmsStandAside(lost) {
  const held = (await bmsInTime(caches.open(BMS_OWN).then(bmsHeld), BMS_ASIDE_LOOK_MS)) || new Set();
  for (const path of Array.isArray(lost) ? lost : []) held.delete(path);
  bmsAnswers = held;
  bmsAsideUntil = Date.now() + BMS_ASIDE_MS;
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (Date.now() < bmsAsideUntil && !(self.navigator && self.navigator.onLine === false)) {
    if (!bmsAnswers.has(request.mode === 'navigate' ? '/index.html' : url.pathname + url.search)) return;
  }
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
  if (event.data && event.data.type === 'BMS_SAVE_THE_REST') event.waitUntil(bmsSaveTheRest());
  // Installed while the worker before it was busy, Chrome may leave this one waiting for minutes (issue #1519): the page asks again.
  if (event.data && event.data.type === 'BMS_TAKE_OVER') event.waitUntil(self.skipWaiting());
  if (event.data && event.data.type === 'BMS_STEP_ASIDE') {
    event.waitUntil(bmsStandAside(event.data.files).then(() => event.ports[0] && event.ports[0].postMessage(BMS_BUILD)));
  }
  // The page asks before it says a new version is ready (issue #1541): another worker of the build it already shows is none.
  if (event.data && event.data.type === 'BMS_WHICH_BUILD' && event.ports[0]) event.ports[0].postMessage(BMS_BUILD);
});

// A newly active worker says which build is active and saves what is missing. Not inside the activate event's waitUntil: the
// page's requests wait for activation to finish. An update saved everything during its install already; after a first install
// every open page also asks (frontend/src/offline/ready.tsx), which keeps the worker alive for it.
self.addEventListener('activate', () => {
  bmsSaveForOffline();
});

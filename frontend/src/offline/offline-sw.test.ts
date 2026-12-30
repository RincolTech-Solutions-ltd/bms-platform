import { createHash, webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

// The worker's own file (public/offline-sw.js) run as it is, with a cache storage and a server of the test's own (ADR-150, issues #1433
// and #1541). A release taken back is an update like any other to a phone: the build before it installs, takes over and opens. An update
// takes its files from the packs, goes on where a visit was cut short, and never takes over unless it is whole. Builds are invented.

const FIRST = '0000000000000001';
const NEXT = '0000000000000002';
const LAST = '0000000000000003';
const CONFIG = '/app-config.json';
const SCRIPT = readFileSync(fileURLToPath(new URL('../../public/offline-sw.js', import.meta.url)), 'utf8');
/** The worker's waits, this many times shorter. */
const FASTER = 100;

const page = (build: string) => `<meta name="bms-build" content="${build}" />`;
const sum = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);

interface Release { build: string; shell: string[]; required: string[]; optional: string[]; texts: Record<string, string>; packs: [string, number, number, number][] }

/** A build of one shell script and three screens, in two packs, with two help pictures of its own. Every file has another name than in any other build, but for `same`. */
function release(build: string, same: Record<string, string> = {}): Release {
  const texts: Record<string, string> = { [`assets/app-${build}.js`]: `app ${build}` };
  for (const name of ['home', 'sell', 'stock']) texts[same[name] ?? `assets/${name}-${build}.js`] = same[name] ? `${name} unchanged` : `${name} ${build}`;
  const [shell, ...required] = Object.keys(texts) as [string, ...string[]];
  return { build, shell: [shell], required, optional: [1, 2].map((n) => `help/${build}-${n}.webp?v=1`), texts, packs: [[`assets/offline-pack-shell-${build}.js`, 10, 0, 1], [`assets/offline-pack-screens-${build}.js`, 900, 1, 3]] };
}

const basic = (x: Response): Response => {
  const clone = x.clone.bind(x);
  return Object.defineProperties(x, { type: { value: 'basic' }, clone: { value: () => basic(clone()) } });
};
const reply = (body: string, type: string, status = 200) => basic(new Response(body, { status, headers: { 'Content-Type': type } }));

/** What a cache holds, as text: a Response kept for long and cloned again and again is not safe from Node's garbage collector. */
interface Kept { text: string; type: string }
const answerOf = (file: Kept | undefined) => file && basic(new Response(file.text, { headers: { 'Content-Type': file.type } }));

function phone() {
  const kept = new Map<string, Map<string, Kept>>();
  const pathOf = (r: string | { url: string }) => {
    const url = new URL(typeof r === 'string' ? r : r.url, 'http://shop');
    return url.pathname + url.search;
  };
  /** How much the phone holds in all, notes too. A full one refuses every put, also of something it has: the new one is written first. */
  const room = { size: Number.POSITIVE_INFINITY };
  const used = () => [...kept.values()].reduce((n, files) => n + files.size, 0);
  const open = async (name: string) => {
    const files = kept.get(name) ?? new Map<string, Kept>();
    kept.set(name, files);
    return {
      match: (r: string) => stored(() => answerOf(files.get(pathOf(r)))),
      keys: async () => [...files.keys()].map((path) => ({ url: `http://shop${path}` })),
      put: async (r: string, v: Response) => {
        const file = { type: v.headers.get('Content-Type') ?? '', text: await v.text() };
        if (used() >= room.size) throw new DOMException('full', 'QuotaExceededError');
        files.set(pathOf(r), file);
      },
    };
  };
  /** What the app itself saved on the phone, which may never answer. */
  const idb = { hangs: false };
  const indexedDB = { databases: () => (idb.hangs ? new Promise<never>(() => undefined) : Promise.resolve([])) };
  /** How long the phone's storage takes to find something (issue #1747); null: it never answers. */
  const storage: { ms: number | null; fails: boolean } = { ms: 0, fails: false };
  const stored = async <T>(find: () => T): Promise<T> => {
    if (storage.fails) throw new DOMException('broken', 'UnknownError');
    if (storage.ms === null) return new Promise<T>(() => undefined);
    if (storage.ms > 0) await new Promise((done) => setTimeout(done, storage.ms! / FASTER));
    return find();
  };
  const caches = {
    open: (name: string) => stored(() => open(name)),
    keys: async () => [...kept.keys()],
    delete: async (name: string) => kept.delete(name),
    match: (r: string) => stored(() => answerOf([...kept.values()].map((files) => files.get(pathOf(r))).find(Boolean))),
  };

  const releases = new Map<string, Release>();
  /** How far the clock of the phone has moved on. */
  const clock = { on: 0 };
  class Clock extends Date {
    static override now = () => Date.now() + clock.on;
  }
  const server = {
    served: FIRST,
    off: false,
    /** The phone has no internet, and knows it. */
    away: false,
    /** Every path asked for, in order. */
    asked: [] as string[],
    /** For each of them, whether the browser's own cache was passed by. */
    past: [] as boolean[],
    /** How many requests run at a time. */
    places: Number.POSITIVE_INFINITY,
    /** What the server does with a path instead of answering it as it should. */
    fault: (_path: string, _signal?: AbortSignal): Response | Promise<Response> | undefined => undefined,
  };
  type Asked = { signal?: AbortSignal; cache?: string };
  const queue: (() => void)[] = [];
  let taken = 0;
  /**
   * Chrome while a worker installs (issue #1687): so many requests at a time, the others held back, and an answer keeps its place until its body
   * was read to the end or let go of. With no limit the answer is passed on as it is.
   */
  const fetch = async (r: string | { url: string }, asked?: Asked) => {
    if (server.places === Number.POSITIVE_INFINITY) return answered(r, asked);
    if (taken >= server.places) {
      await new Promise<void>((go, no) => {
        queue.push(go);
        asked?.signal?.addEventListener('abort', () => {
          if (queue.includes(go)) queue.splice(queue.indexOf(go), 1);
          no(asked.signal?.reason);
        });
      });
    }
    taken += 1;
    let held = true;
    const free = () => {
      if (!held) return;
      held = false;
      taken -= 1;
      queue.shift()?.();
    };
    try {
      const response = await answered(r, asked);
      const from = response.body!.getReader();
      const body = new ReadableStream<Uint8Array>({
        pull: async (to) => {
          const { done, value } = await from.read().catch((e: unknown) => {
            free();
            throw e;
          });
          if (!done) return to.enqueue(value);
          free();
          to.close();
        },
        cancel: free,
      }, { highWaterMark: 0 });
      return basic(new Response(body, { status: response.status, headers: response.headers }));
    } catch (e) {
      free();
      throw e;
    }
  };
  const answered = async (r: string | { url: string }, asked?: Asked) => {
    const path = pathOf(r);
    server.asked.push(path);
    server.past.push(asked?.cache === 'reload');
    if (server.away) throw new TypeError('Load failed');
    if (server.off) return reply('<title>Error 1033</title>', 'text/html', 530);
    const fault = server.fault(path, asked?.signal);
    // As a browser does: a question that was given up ends.
    if (fault) return Promise.race([fault, new Promise<Response>((_, no) => asked?.signal?.addEventListener('abort', () => no(asked.signal?.reason)))]);
    if (path === CONFIG) return reply('{"platformHost":"shop"}', 'application/json');
    if (path === '/index.html') return reply(page(server.served), 'text/html');
    if (path === '/app-build.json') return reply(JSON.stringify({ build: server.served }), 'application/json');
    if (path === '/offline-files.json') {
      const { build, shell, required, optional } = releases.get(server.served)!;
      return reply(JSON.stringify({ build, shell, required, optional }), 'application/json');
    }
    // The files of every build stay servable (ADR-078).
    for (const { texts, packs, shell, required, optional } of releases.values()) {
      if (optional.includes(path.slice(1))) return reply('picture', 'image/webp');
      const text = texts[path.slice(1)];
      if (text !== undefined) return reply(text, 'text/javascript');
      const pack = packs.find(([name]) => `/${name}` === path);
      if (pack) return reply(JSON.stringify(Object.fromEntries([...shell, ...required].slice(pack[2], pack[2] + pack[3]).map((n) => [`/${n}`, texts[n]]))), 'text/javascript');
    }
    return reply('404', 'text/plain', 404);
  };

  /** The browser's registration, the same for every worker of the phone. A worker is what another one can send a message to. */
  interface Worker { postMessage: (data: unknown, ports: MessagePort[]) => void }
  const registration: { active: Worker | null; waiting: Worker | null; update: () => Promise<void> } = { active: null, waiting: null, update: async () => undefined };
  /** A worker of this build installs and waits; `takeOver` puts it in charge. */
  const install = async (build: string, made = releases.get(build) ?? release(build)) => {
    releases.set(build, made);
    const on = new Map<string, (event: Record<string, unknown>) => void>();
    const { shell, required, optional, texts, packs } = made;
    const checks = [...shell, ...required].map((name) => [sum(texts[name]!), 100]);
    const self = {
      BMS_BUILD: build, BMS_FILES: { build, shell, required, optional, checks, packs }, crypto: webcrypto,
      location: { origin: 'http://shop', host: 'shop' }, clients: { matchAll: async () => [] },
      registration, navigator: { get onLine() { return !server.away; } }, addEventListener: (t: string, h: (event: Record<string, unknown>) => void) => void on.set(t, h),
    };
    const soon = (fn: () => void, ms: number) => setTimeout(fn, ms / FASTER);
    runInNewContext(SCRIPT, {
      self, caches, fetch, URL, Response, TypeError, TextEncoder, TextDecoder, AbortController, MessageChannel, Uint8Array, indexedDB, setTimeout: soon, clearTimeout, Date: Clock, console,
    });
    const during = async (type: string, event: Record<string, unknown> = {}) => {
      const waits: Promise<unknown>[] = [];
      on.get(type)?.({ ...event, waitUntil: (p: Promise<unknown>) => void waits.push(p) });
      await Promise.all(waits);
    };
    const save = () => during('message', { data: { type: 'BMS_SAVE_FOR_OFFLINE' } });
    const rest = () => during('message', { data: { type: 'BMS_SAVE_THE_REST' } });
    const worker: Worker = { postMessage: (data, ports) => void during('message', { data, ports }) };
    await during('install');
    if (registration.active) registration.waiting = worker;
    else registration.active = worker;
    const takeOver = async () => {
      Object.assign(registration, { active: worker, waiting: null });
      await save();
    };
    /** Whether the worker answers this itself; else the browser asks the server, as with no worker. */
    const answers = (url: string, mode = 'navigate') => {
      let own = false;
      on.get('fetch')?.({ request: { method: 'GET', mode, url, headers: new Headers() }, respondWith: (r: Promise<Response>) => { own = true; r.catch(() => undefined); }, stopImmediatePropagation: () => undefined, waitUntil: () => undefined });
      return own;
    };
    const get = async (url: string, mode = 'navigate', headers = {}) => {
      let answer: Promise<Response> | undefined;
      const waitUntil = () => undefined;
      on.get('fetch')?.({ request: { method: 'GET', mode, url, headers: new Headers(headers) }, respondWith: (r: Promise<Response>) => (answer = r), stopImmediatePropagation: () => undefined, waitUntil });
      return (await (await answer)?.text()) ?? '';
    };
    return Object.assign(get, { save, rest, during, takeOver, answers });
  };
  /** A worker of this build: it installs and, when that went well, takes over, as the browser does. */
  const update = async (build: string, made?: Release) => {
    const worker = await install(build, made);
    await worker.takeOver();
    return worker;
  };
  /** The server serves this build from now on, and the phone's next check finds it. */
  const deploy = async (build: string, made?: Release) => {
    server.served = build;
    return update(build, made);
  };
  const files = (build: string) => [...(kept.get(`bms-assets-${build}`)?.keys() ?? [])].filter((path) => path.startsWith('/assets/'));
  /** What was asked for under /assets/ since the last look. */
  const assets = () => server.asked.splice(0).filter((path) => path.startsWith('/assets/'));
  const ready = () => JSON.parse(kept.get('bms-offline-status')?.get('/__bms-offline-ready')?.text ?? '{}') as { build?: string };
  return { deploy, install, update, registration, kept, room, used, server, storage, idb, clock, files, assets, ready };
}

describe('a release that is taken back (issue #1433)', () => {
  it('the build before it installs again and is what every open gets, saved whole', async () => {
    const { deploy, files, ready } = phone();
    expect(await (await deploy(FIRST))('http://shop/staff')).toContain(FIRST);
    expect(await (await deploy(NEXT))('http://shop/staff')).toContain(NEXT);
    const open = await deploy(FIRST);
    for (const path of ['/staff', '/staff/retail/sale', '/']) expect(await open(`http://shop${path}`)).toContain(FIRST);
    expect(files(FIRST)).toContain(`/assets/app-${FIRST}.js`);
    expect(ready()).toMatchObject({ build: FIRST });
  });

  it('the old web server in its last seconds beside the new one takes no phone back (issue #1541)', async () => {
    const { deploy, update, server, ready } = phone();
    await deploy(FIRST);
    const open = await deploy(NEXT);
    // The check for a new version was answered by the old server; every other question is answered by the one or the other.
    let turn = 0;
    server.fault = (path) => (path === '/app-build.json' ? reply(JSON.stringify({ build: turn++ % 2 ? NEXT : FIRST }), 'application/json') : undefined);
    await expect(update(FIRST)).rejects.toThrow('earlier build');
    await open.save();
    expect(ready()).toMatchObject({ build: NEXT });
    // Really taken back a moment later: it comes, also when a weak line loses some of the answers.
    let lost = 0;
    server.fault = (path) => (path === '/app-build.json' && lost++ % 2 ? (lost % 4 ? reply('502', 'text/plain', 502) : Promise.reject(new TypeError('Failed to fetch'))) : undefined);
    expect(await (await deploy(FIRST))('http://shop/staff')).toContain(FIRST);
  });
});

describe('a worker or a storage that does not answer (issue #1747)', () => {
  const HOME = `http://shop/assets/home-${FIRST}.js`;

  it('a storage that never answers: the page, its files and the configuration come from the server', async () => {
    const { deploy, storage, server } = phone();
    const open = await deploy(FIRST);
    storage.ms = null;
    server.fault = (path) => (path === '/staff' ? reply(page(FIRST), 'text/html') : undefined);
    expect(await open('http://shop/staff')).toContain(FIRST);
    expect(await open(HOME, 'cors')).toBe(`home ${FIRST}`);
    expect(await open(HOME, 'cors', { 'Bms-Fresh': '1' })).toBe(`home ${FIRST}`);
    expect(await open(`http://shop${CONFIG}`, 'cors')).toContain('platformHost');
  });

  it('and with no internet either: the worker\'s own page and not an empty one, and a file fails instead of hanging', async () => {
    const { deploy, storage, server } = phone();
    const open = await deploy(FIRST);
    storage.ms = null;
    server.away = true;
    expect(await open('http://shop/staff')).toContain('No internet');
    await expect(open(HOME, 'cors')).rejects.toThrow('Load failed');
    await expect(open(`http://shop${CONFIG}`, 'cors')).rejects.toThrow('Load failed');
  });

  it('a storage that is only slow, with no internet: what it finds late still opens the app', async () => {
    const { deploy, storage, server } = phone();
    const open = await deploy(FIRST);
    storage.ms = 2_500;
    server.away = true;
    expect(await open('http://shop/staff')).toContain(FIRST);
    expect(await open(HOME, 'cors')).toBe(`home ${FIRST}`);
  });

  const hangs = () => new Promise<Response>(() => undefined);
  /** An answer whose body comes in pieces this far apart, and then ends, breaks off or stops. */
  const inPieces = (text: string, type: string, apart: number, end: 'whole' | 'breaks off' | 'stops', gaps = Number.POSITIVE_INFINITY) => {
    const pieces = text.match(/[^]{1,4}/g)!.slice(0, end === 'whole' ? undefined : 2);
    let gap = 0;
    return basic(new Response(new ReadableStream<Uint8Array>({
      pull: async (to) => {
        if (gap++ < gaps) await new Promise((done) => setTimeout(done, apart / FASTER));
        const piece = pieces.shift();
        if (piece !== undefined) return to.enqueue(new TextEncoder().encode(piece));
        if (end === 'whole') to.close();
        else if (end === 'breaks off') to.error(new TypeError('Load failed'));
        else await hangs();
      },
    }, { highWaterMark: 0 }), { headers: { 'Content-Type': type } }));
  };
  /** What the server would give, for the page of any address or a file. */
  const whole = (path: string): [string, string] => (path.startsWith('/assets/') ? [`${/[a-z]+/.exec(path.slice(8))![0]} ${FIRST}`, 'text/javascript'] : [`${page(FIRST)} from the server`, 'text/html']);
  const signIn = () => reply('<title>Hotel Wi-Fi</title>', 'text/html');
  /** Every way in which the network fails. */
  const FAILS: Record<string, (path: string) => Response | Promise<Response>> = {
    'requests are refused': () => Promise.reject(new TypeError('Load failed')),
    'nothing answers': hangs,
    'the headers take 20 s': (path) => new Promise((done) => setTimeout(() => done(reply(...whole(path))), 20_000 / FASTER)),
    'the body takes 20 s and more': (path) => inPieces(...whole(path), 5_000, 'whole'),
    'the body has a gap of 12 s': (path) => inPieces(...whole(path), 12_000, 'whole', 1),
    'the body breaks off': (path) => inPieces(...whole(path), 0, 'breaks off'),
    'the body stops': (path) => inPieces(...whole(path), 0, 'stops'),
    'a file comes broken': (path) => (path.startsWith('/assets/') ? reply('export {', 'text/javascript') : hangs()),
    'the page of another network comes': signIn,
    'it sends to a sign-in page': (path) => (path.startsWith('/assets/') ? Object.defineProperty(signIn(), 'redirected', { value: true }) : Object.defineProperties(new Response(null), { type: { value: 'opaqueredirect' }, status: { value: 0 }, ok: { value: false } })),
    'the server says 404': () => reply('404', 'text/plain', 404),
    'the server says 500': () => reply('500', 'text/plain', 500),
    'the gateway gave up (502)': () => reply('502', 'text/plain', 502),
    'the server is down behind its gateway (530)': () => reply('<title>Error 1033</title>', 'text/html', 530),
  };
  describe.each([3_400, 8_000])('a storage that takes %i ms (reviews of #1751)', (ms) => {
    it.each(Object.entries(FAILS))('%s: the saved page, file and configuration are the answer', async (what, fault) => {
      const { deploy, storage, server } = phone();
      const open = await deploy(FIRST);
      await open(`http://shop${CONFIG}`, 'cors');
      // Each lookup asks the storage twice.
      storage.ms = ms / 2;
      server.fault = fault;
      const shown = await open('http://shop/staff');
      expect(shown).toContain(FIRST);
      expect(shown).not.toContain('from the server');
      expect(await open(HOME, 'cors')).toBe(`home ${FIRST}`);
      // As before #1747 the configuration of the server goes first when its headers are good; only its loss is made good here.
      if (!what.startsWith('the body') && what !== 'a file comes broken') expect(await open(`http://shop${CONFIG}`, 'cors')).toContain('platformHost');
      // The page asks for the server's own copy: a bad one is not better than the saved one either. One that never comes is the page's to give up.
      if (what !== 'nothing answers') expect(await open(HOME, 'cors', { 'Bms-Fresh': '1' })).toBe(`home ${FIRST}`);
    });
  });

  it('nothing is saved, and the phone says so: what the server gives is taken whatever it is, a slow body too', async () => {
    const { deploy, kept, server } = phone();
    const open = await deploy(FIRST);
    kept.get(`bms-assets-${FIRST}`)!.clear();
    server.fault = FAILS['the body takes 20 s and more']!;
    expect(await open('http://shop/staff')).toContain('from the server');
    server.fault = signIn;
    expect(await open('http://shop/staff')).toContain('Hotel');
    // Not one that is not whole.
    server.fault = FAILS['the body breaks off']!;
    expect(await open('http://shop/staff')).toContain('<h1>The app did not open</h1>');
    await expect(open(HOME, 'cors')).rejects.toThrow('Load failed');
  });

  /** One slow line: the headers of all come at once, and each body waits until the one before it is done. */
  const oneLine = (apart: number) => {
    let free = Promise.resolve();
    return (path: string) => {
      const [text, type] = whole(path);
      const pieces = text.match(/[^]{1,4}/g)!;
      const mine = free;
      let done = () => {};
      free = new Promise((end) => (done = end));
      return basic(new Response(new ReadableStream<Uint8Array>({
        start: () => mine,
        pull: async (to) => {
          await new Promise((next) => setTimeout(next, apart / FASTER));
          const piece = pieces.shift();
          if (piece !== undefined) return to.enqueue(new TextEncoder().encode(piece));
          done();
          to.close();
        },
        cancel: done,
      }, { highWaterMark: 0 }), { headers: { 'Content-Type': type } }));
    };
  };
  // Nothing better can come than what the line brings, so this worker never gives up sooner than the one before #1747 (third review of #1751).
  it.each([
    ['says that it holds nothing', 0, true],
    ['says so after 8 s', 4_000, true],
    ['takes 20 s to say so', 10_000, true],
    ['never says anything', null, false],
  ])('the storage %s: four files on one slow line all come, each asked for once', async (_words, ms, empty) => {
    const { deploy, kept, storage, server } = phone();
    const open = await deploy(FIRST);
    if (empty) kept.get(`bms-assets-${FIRST}`)!.clear();
    storage.ms = ms;
    server.fault = oneLine(3_000);
    server.asked.length = 0;
    const names = ['app-', 'home-', 'sell-', 'stock-'].map((name) => `/assets/${name}${FIRST}.js`);
    const texts = await Promise.all(names.map((path) => open(`http://shop${path}`, 'cors')));
    expect(texts).toEqual(names.map((path) => whole(path)[0]));
    expect(server.asked.filter((path) => path.startsWith('/assets/')).sort()).toEqual([...names].sort());
  });

  it.each([
    ['a gap of 12 s', 12_000, 0],
    ['a gap of 12 s, and a storage that takes 8 s', 12_000, 4_000],
    ['a gap of 12 s, and a storage that takes 40 s', 12_000, 20_000],
    ['a gap of 5 minutes', 300_000, 0],
  ])('nothing is saved, and the line has %s: the page and its file open', async (_words, gap, ms) => {
    const { deploy, kept, storage, server } = phone();
    const open = await deploy(FIRST);
    kept.get(`bms-assets-${FIRST}`)!.clear();
    storage.ms = ms;
    server.fault = (path) => inPieces(...whole(path), gap, 'whole', 1);
    expect(await open('http://shop/staff')).toContain('from the server');
    expect(await open(HOME, 'cors')).toBe(`home ${FIRST}`);
    expect(await open(HOME, 'cors', { 'Bms-Fresh': '1' })).toBe(`home ${FIRST}`);
  }, 20_000);

  it.each([['page', 'http://shop/staff', 'navigate'], ['file', HOME, 'cors']])('nothing is saved, the storage says so late, and the line comes back at that moment: the %s is asked for once more', async (_what, url, mode) => {
    const { deploy, kept, storage, server } = phone();
    const open = await deploy(FIRST);
    kept.get(`bms-assets-${FIRST}`)!.clear();
    storage.ms = 10_000;
    const from = Date.now();
    server.fault = (path) => (Date.now() - from < 19_000 / FASTER ? Promise.reject(new TypeError('Load failed')) : reply(...whole(path)));
    expect(await open(url, mode)).toMatch(/from the server|^home/);
  });

  it.each([['cannot be read', 0], ['never answers', null]])('a storage that %s: a line with a gap of 12 s still opens the app', async (_words, ms) => {
    const { deploy, storage, server } = phone();
    const open = await deploy(FIRST);
    storage.fails = ms === 0;
    storage.ms = ms;
    server.fault = FAILS['the body has a gap of 12 s']!;
    expect(await open('http://shop/staff')).toContain('from the server');
    expect(await open(HOME, 'cors')).toBe(`home ${FIRST}`);
  });

  it('an answer that is given up is let go of, so its request does not stay open beside the next one', async () => {
    const { deploy, storage, server } = phone();
    const open = await deploy(FIRST);
    storage.ms = null;
    let running = 0;
    let most = 0;
    server.fault = () => {
      most = Math.max(most, ++running);
      return basic(new Response(new ReadableStream({ pull: () => hangs().then(() => undefined), cancel: () => void (running -= 1) }, { highWaterMark: 0 }), { headers: { 'Content-Type': 'text/javascript' } }));
    };
    await expect(open(HOME, 'cors')).rejects.toThrow('the line is silent');
    expect([server.asked.filter((path) => path.includes('home')).length, most, running]).toEqual([3, 1, 0]);
  });

  it('a storage that takes 8 s with no internet, and the phone knows it: the app opens (review of #1751)', async () => {
    const { deploy, storage, server } = phone();
    const open = await deploy(FIRST);
    storage.ms = 4_000;
    server.away = true;
    expect(await open('http://shop/staff')).toContain(FIRST);
    expect(await open(HOME, 'cors')).toBe(`home ${FIRST}`);
  });

  it('a storage slower than the server: what comes first is the answer', async () => {
    const { deploy, storage, server } = phone();
    const open = await deploy(FIRST);
    storage.ms = 10_000;
    server.fault = (path) => (path === '/staff' ? reply(`${page(FIRST)} from the server`, 'text/html') : undefined);
    expect(await open('http://shop/staff')).toContain('from the server');
    server.asked.length = 0;
    expect(await open(HOME, 'cors')).toBe(`home ${FIRST}`);
    expect(server.asked).toEqual([`/assets/home-${FIRST}.js`]);
  });

  it('neither the storage nor the server ever answers: the page gets an end all the same', async () => {
    const { deploy, storage, server } = phone();
    const open = await deploy(FIRST);
    storage.ms = null;
    server.fault = hangs;
    expect(await open('http://shop/staff')).toContain('Tap Open again.');
    await expect(open(HOME, 'cors')).rejects.toThrow('no answer in time');
  });

  it("the server's own copy asked for on a line where nothing at all comes: the kept file in the end, and not an error", async () => {
    const { deploy, server } = phone();
    const open = await deploy(FIRST);
    server.fault = hangs;
    expect(await open(HOME, 'cors', { 'Bms-Fresh': '1' })).toBe(`home ${FIRST}`);
  });

  // The storage says that it holds nothing, or says nothing; and what is known of the internet.
  const cleared = "The app's own files are not on this phone right now (the phone cleared them)";
  it.each([
    [true, 'no internet, and the phone knows', ['<h1>No internet</h1>', cleared, 'Turn on mobile data', '>Try again<']],
    [false, 'no internet, and the phone knows', ['<h1>No internet</h1>', '<p>The app did not open. Turn on mobile data or Wi-Fi, then tap Open again.</p>', '>Open again<']],
    [true, 'the page does not come, and the server answers', ['<h1>The app did not open</h1>', 'This page did not open, but the internet works. Tap Try again.', '>Try again<']],
    [false, 'the page does not come, and the server answers', ['<h1>The app did not open</h1>', 'This page did not open, but the internet works. Tap Try again.', '>Try again<']],
    [true, 'nothing comes', ['<title>The app did not open</title>', '<h1>The app did not open</h1>', '<p>Tap Open again.</p>', '>Open again<']],
    [false, 'nothing comes', ['<title>The app did not open</title>', '<h1>The app did not open</h1>', '<p>Tap Open again.</p>', '>Open again<']],
    [true, 'the gateway answers for the server', ['<h1>BMS cannot be reached right now</h1>', cleared, 'Wait a few minutes', '>Try again<']],
    [false, 'the gateway answers for the server', ['<h1>BMS cannot be reached right now</h1>', '<p>The app did not open. Wait a few minutes, then tap Open again.</p>', '>Open again<']],
  ])("the worker's own page says only what is known (cleared: %s; %s)", async (empty, line, words) => {
    const { deploy, kept, storage, server } = phone();
    const open = await deploy(FIRST);
    if (empty) kept.get(`bms-assets-${FIRST}`)!.clear();
    else storage.ms = null;
    server.away = line === 'no internet, and the phone knows';
    server.fault = (path) => (line.startsWith('the gateway') ? reply('502', 'text/plain', 502) : path === '/healthz' && line.endsWith('the server answers') ? reply('{}', 'application/json') : Promise.reject(new TypeError('Load failed')));
    const shown = await open('http://shop/staff');
    for (const word of words) expect(shown).toContain(word);
    for (const word of ['No internet', cleared, 'the internet works', 'Turn on mobile data', 'The app did not open']) if (!words.some((said) => said.includes(word))) expect(shown).not.toContain(word);
    // It does nothing by itself.
    expect(shown).not.toContain('waiting,');
  });

  it('the page of the worker itself waits no longer than 3 seconds for what the person saved, and does not call it nothing', async () => {
    const { deploy, kept, server, idb } = phone();
    const open = await deploy(FIRST);
    kept.get(`bms-assets-${FIRST}`)!.delete('/index.html');
    server.away = true;
    expect(await open('http://shop/staff')).toContain('Nothing of yours is saved on this phone yet.');
    idb.hangs = true;
    const words = await open('http://shop/staff');
    expect(words).toContain('No internet');
    expect(words).not.toContain('Nothing of yours is saved');
  });

  it('standing aside, and the phone knows that it is offline: also what it does not hold is its own to answer', async () => {
    const { deploy, kept, server } = phone();
    const open = await deploy(FIRST);
    kept.get(`bms-assets-${FIRST}`)!.delete('/index.html');
    await aside(open, [`/assets/home-${FIRST}.js`]);
    expect([open.answers('http://shop/staff'), open.answers(HOME, 'cors')]).toEqual([false, false]);
    server.away = true;
    expect([open.answers('http://shop/staff'), open.answers(HOME, 'cors')]).toEqual([true, true]);
  });

  const SELL = `http://shop/assets/sell-${FIRST}.js`;
  const aside = async (open: Awaited<ReturnType<ReturnType<typeof phone>['deploy']>>, files?: string[]) => {
    const said = vi.fn();
    await open.during('message', { data: { type: 'BMS_STEP_ASIDE', files }, ports: [{ postMessage: said }] });
    expect(said).toHaveBeenCalledExactlyOnceWith(FIRST);
  };

  it('asked to stand aside it leaves the lost file and what it does not hold to the browser, for ten minutes and no longer; nothing that is saved goes', async () => {
    const { deploy, clock, kept } = phone();
    const open = await deploy(FIRST);
    kept.get(`bms-assets-${FIRST}`)!.delete(`/assets/stock-${FIRST}.js`);
    const saved = () => JSON.stringify([...kept].map(([name, held]) => [name, [...held.keys()]]));
    const before = saved();
    const all = () => [open.answers('http://shop/staff'), open.answers(SELL, 'cors'), open.answers(HOME, 'cors'), open.answers(`http://shop/assets/stock-${FIRST}.js`, 'cors')];
    expect(all()).toEqual([true, true, true, true]);
    await aside(open, [`/assets/home-${FIRST}.js`]);
    expect(all()).toEqual([true, true, false, false]);
    clock.on = 10 * 60_000 - 1_000;
    expect(all()).toEqual([true, true, false, false]);
    clock.on = 10 * 60_000 + 1_000;
    expect(all()).toEqual([true, true, true, true]);
    expect(saved()).toBe(before);
  });

  it('with a storage that hangs it leaves everything to the browser, the page too', async () => {
    const { deploy, storage } = phone();
    const open = await deploy(FIRST);
    storage.ms = null;
    await aside(open);
    expect([open.answers('http://shop/staff'), open.answers(SELL, 'cors')]).toEqual([false, false]);
  });

  it.each([true, false])('standing aside, and the internet goes (the phone knows it: %s): a start opens from the saved copy all the same', async (knows) => {
    const { deploy, server } = phone();
    const open = await deploy(FIRST);
    await aside(open);
    if (knows) server.away = true;
    else server.fault = () => Promise.reject(new TypeError('Load failed'));
    expect(await open('http://shop/staff')).toContain(FIRST);
    expect(await open(`http://shop/assets/app-${FIRST}.js`, 'cors')).toBe(`app ${FIRST}`);
    expect(await open(HOME, 'cors')).toBe(`home ${FIRST}`);
  });
});

describe('the server is off and Cloudflare answers for it (ADR-222)', () => {
  it('opens the saved app with its kept host configuration, and says so plainly once the files are gone', async () => {
    const { deploy, kept, server } = phone();
    const open = await deploy(FIRST);
    expect(await open(`http://shop${CONFIG}`, 'cors')).toContain('platformHost');
    server.off = true;
    expect(await open('http://shop/staff')).toContain(FIRST);
    expect(await open(`http://shop${CONFIG}`, 'cors')).toContain('platformHost');
    kept.delete(`bms-assets-${FIRST}`);
    const gone = await open('http://shop/staff');
    expect(gone).toContain('BMS cannot be reached right now');
    expect(gone).not.toContain('Error 1033');
  });

  it('leaves /robots.txt to the server, never the saved app (issue #1620)', async () => {
    const { deploy } = phone();
    const open = await deploy(FIRST);
    expect(await open('http://shop/robots.txt')).toBe('');
    expect(await open('http://shop/robots.txt/x')).toContain(FIRST);
  });
});

describe('an update fetches little, and in few questions (issue #1541)', () => {
  it('takes every file from the packs, each saved as the script it is', async () => {
    const { deploy, kept, files, assets } = phone();
    await deploy(FIRST);
    // A first visit has the shell's files already, from opening the page: they are not sent twice.
    expect(assets()).not.toContain(`/assets/offline-pack-shell-${FIRST}.js`);
    const open = await deploy(NEXT);
    expect(assets()).toEqual([`/assets/offline-pack-shell-${NEXT}.js`, `/assets/offline-pack-screens-${NEXT}.js`]);
    expect(files(NEXT)).toHaveLength(4);
    expect(kept.get(`bms-assets-${NEXT}`)?.get(`/assets/sell-${NEXT}.js`)?.type).toContain('text/javascript');
    expect(await open(`http://shop/assets/sell-${NEXT}.js`, 'cors')).toBe(`sell ${NEXT}`);
  });

  it('a phone that has most of the files copies them and fetches only the others, not the pack', async () => {
    const { deploy, files, assets } = phone();
    const same = { home: 'assets/home-same.js', stock: 'assets/stock-same.js' };
    await deploy(FIRST, release(FIRST, same));
    assets();
    await deploy(NEXT, release(NEXT, same));
    expect(assets()).toEqual([`/assets/offline-pack-shell-${NEXT}.js`, `/assets/sell-${NEXT}.js`]);
    expect(files(NEXT)).toHaveLength(4);
  });
});

describe('what no staff screen needs comes last (issue #1622)', () => {
  it('a new version that takes over asks for no picture beside the first figures; they come when the page says it is quiet', async () => {
    const { deploy, server, ready } = phone();
    await (await deploy(FIRST)).rest();
    server.asked.length = 0;
    const open = await deploy(NEXT);
    expect(ready()).toMatchObject({ build: NEXT });
    expect(server.asked.filter((path) => path.startsWith('/help/'))).toEqual([]);
    await Promise.all([open.rest(), open.rest()]);
    expect(server.asked.filter((path) => path.startsWith('/help/')).sort()).toEqual([`/help/${NEXT}-1.webp?v=1`, `/help/${NEXT}-2.webp?v=1`]);
  });
});

describe('an update that cannot be whole leaves the build on the phone in charge (issue #1541)', () => {
  const down = () => Promise.reject(new TypeError('Failed to fetch'));

  // Review of #1626: only the build before stays beside the new one, and that one may have been closed before it had its pictures.
  it('pictures only the oldest build holds are copied before it goes, with nothing fetched', async () => {
    const { deploy, server, kept } = phone();
    const first = release(FIRST);
    await (await deploy(FIRST, first)).rest();
    await deploy(NEXT, { ...release(NEXT), optional: first.optional });
    server.asked.splice(0);
    await deploy(LAST, { ...release(LAST), optional: first.optional });
    expect([...(kept.get(`bms-assets-${LAST}`)?.keys() ?? [])]).toEqual(expect.arrayContaining(first.optional.map((name) => `/${name}`)));
    expect(server.asked.filter((path) => path.startsWith('/help/'))).toEqual([]);
  });

  it('a visit cut short: the old build opens, its worker keeps what was saved, and the next visit fetches only the rest', async () => {
    const { deploy, server, files, assets, ready } = phone();
    const open = await deploy(FIRST);
    server.fault = (path) => (path.startsWith('/assets/') && !/shell|app/.test(path) ? down() : undefined);
    await expect(deploy(NEXT)).rejects.toThrow('could not be saved');
    expect(files(NEXT)).toEqual([`/assets/app-${NEXT}.js`]);
    // The next opening is still the old build's: its worker saves and tidies first.
    await open.save();
    expect(await open('http://shop/staff')).toContain(FIRST);
    expect(ready()).toMatchObject({ build: FIRST });
    expect(files(NEXT)).toEqual([`/assets/app-${NEXT}.js`]);
    server.fault = () => undefined;
    assets();
    expect(await (await deploy(NEXT))('http://shop/staff')).toContain(NEXT);
    expect(assets()).toEqual([`/assets/offline-pack-screens-${NEXT}.js`]);
  });

  it('and when another release came in between, that one takes over and the half saved one goes', async () => {
    const { deploy, server, kept } = phone();
    await deploy(FIRST);
    server.fault = (path) => (path.includes('sell') || path.includes('screens') ? down() : undefined);
    await expect(deploy(NEXT)).rejects.toThrow();
    server.fault = () => undefined;
    expect(await (await deploy(LAST))('http://shop/staff')).toContain(LAST);
    expect([...kept.keys()].filter((name) => name.startsWith('bms-assets-')).sort()).toEqual([`bms-assets-${FIRST}`, `bms-assets-${LAST}`]);
  });

  it.each([
    ['is not there', () => reply('404', 'text/plain', 404)],
    ['is the page answered in its place', () => reply(page(NEXT), 'text/html')],
    ['is cut off', () => reply('{"/assets/home', 'text/javascript')],
    ['holds other text', () => reply(JSON.stringify({ [`/assets/home-${NEXT}.js`]: 'something else', [`/assets/sell-${NEXT}.js`]: 7 }), 'text/javascript')],
    ['breaks', down],
    ['never answers', () => new Promise<Response>(() => undefined)],
    ['stops in the middle', (signal?: AbortSignal) => basic(new Response(new ReadableStream({
      start(body) {
        body.enqueue(new TextEncoder().encode('{"/assets/home'));
        signal?.addEventListener('abort', () => body.error(signal.reason));
      },
    }), { headers: { 'Content-Type': 'text/javascript' } }))],
  ])('a pack that %s: its files are fetched one by one, and the build is whole', async (_, answer) => {
    const { deploy, server, files, kept } = phone();
    await deploy(FIRST);
    server.fault = (path, signal) => (path.includes('/offline-pack-') ? answer(signal) : undefined);
    expect(await (await deploy(NEXT))('http://shop/staff')).toContain(NEXT);
    expect(files(NEXT)).toHaveLength(4);
    expect(kept.get(`bms-assets-${NEXT}`)?.get(`/assets/home-${NEXT}.js`)?.text).toBe(`home ${NEXT}`);
  });

  it.each([
    ['another file', () => reply('sell, but not this build', 'text/javascript')],
    ['half the file', () => reply('sell 0000', 'text/javascript')],
    ['the page', () => reply(page(NEXT), 'text/html')],
  ])('%s answered for a file, twice: the update waits, and the old build opens', async (_, answer) => {
    const { deploy, server } = phone();
    const open = await deploy(FIRST);
    server.fault = (path) => (path.includes('/offline-pack-') ? reply('404', 'text/plain', 404) : path.includes('/sell-') ? answer() : undefined);
    await expect(deploy(NEXT)).rejects.toThrow('could not be saved');
    expect(await open('http://shop/staff')).toContain(FIRST);
    expect(await open(`http://shop/assets/sell-${FIRST}.js`, 'cors')).toBe(`sell ${FIRST}`);
  });

  it('more failed answers than the browser runs requests at a time: each gives its place back, and the build is whole (issue #1687)', async () => {
    const { deploy, server, files } = phone();
    await deploy(FIRST);
    server.places = 3;
    let failed = 0;
    server.fault = (path) => (path.startsWith('/assets/') && failed < 5 ? (failed++, reply('503 Service Unavailable', 'text/plain', 503)) : undefined);
    expect(await (await deploy(NEXT))('http://shop/staff')).toContain(NEXT);
    expect(files(NEXT)).toHaveLength(4);
    expect(failed).toBe(5);
  });

  it('a dead line takes every place and then comes back: the silent requests are given up, and the build is whole (issue #1687)', async () => {
    const { deploy, server, files } = phone();
    await deploy(FIRST);
    server.places = 3;
    let silent = 0;
    server.fault = (path) => {
      if (path.includes('/offline-pack-')) return down();
      return path.startsWith('/assets/') && silent < 6 ? (silent++, new Promise<Response>(() => undefined)) : undefined;
    };
    expect(await (await deploy(NEXT))('http://shop/staff')).toContain(NEXT);
    expect(files(NEXT)).toHaveLength(4);
    expect(silent).toBe(6);
  });

  /** A release with so many more files of its own, as the app has: some 350. */
  const big = (build: string, count: number): Release => {
    const made = release(build);
    const more = Array.from({ length: count }, (_, i) => [`assets/more${i}-${build}.js`, `more ${i} ${build}`] as const);
    return { ...made, required: [...made.required, ...more.map(([name]) => name)], texts: { ...made.texts, ...Object.fromEntries(more) } };
  };

  /** The server is in trouble from the 50th file on, for so long; Infinity: for good. */
  const troubled = (server: ReturnType<typeof phone>['server'], ms: number) => {
    let good = 0;
    let since = 0;
    server.fault = (path) => {
      if (!path.startsWith('/assets/') || (!path.includes('/offline-pack-') && good++ < 50)) return undefined;
      if (!path.includes('/offline-pack-')) since ||= Date.now();
      return !since || Date.now() - since < ms / FASTER ? reply('503 Service Unavailable', 'text/plain', 503) : undefined;
    };
  };

  it('a server that only gives errors: the saving asks for about forty files more, ends, and the next one fetches only the rest (issue #1705)', async () => {
    const { deploy, install, server, files, assets } = phone();
    const open = await deploy(FIRST);
    const next = big(NEXT, 300);
    server.served = NEXT;
    assets();
    troubled(server, Number.POSITIVE_INFINITY);
    await expect(install(NEXT, next)).rejects.toThrow('could not be saved');
    const kept = files(NEXT).length;
    expect(kept).toBeGreaterThan(30);
    // Those kept, the packs, the twenty, the ones on their way beside the last, and ten looks whether the server is back.
    expect(assets().length).toBeLessThanOrEqual(kept + 2 + 20 + 11 + 10);
    expect(await open('http://shop/staff')).toContain(FIRST);
    server.fault = (path) => (path.includes('/offline-pack-') ? reply('404', 'text/plain', 404) : undefined);
    await install(NEXT, next);
    expect(assets().filter((path) => !path.includes('/offline-pack-'))).toHaveLength(304 - kept);
  });

  it.each([1_000, 5_000, 10_000, 20_000])('a server away for %i ms: the same saving waits, goes on and is whole, with few requests meanwhile (issue #1705)', async (ms) => {
    const { deploy, server, files, assets } = phone();
    await deploy(FIRST);
    assets();
    troubled(server, ms);
    expect(await (await deploy(NEXT, big(NEXT, 300)))('http://shop/staff')).toContain(NEXT);
    expect(files(NEXT)).toHaveLength(304);
    expect(assets().length).toBeLessThanOrEqual(304 + 2 + 20 + 11 + 10);
  });

  it('a server that answers one question and refuses a burst: the saving ends after a few waits (issue #1722)', async () => {
    const { deploy, install, server, assets } = phone();
    const open = await deploy(FIRST);
    server.served = NEXT;
    assets();
    let last = 0;
    server.fault = (path) => {
      if (!path.startsWith('/assets/')) return undefined;
      const quiet = Date.now() - last > 1_500 / FASTER;
      last = Date.now();
      return path.includes('/offline-pack-') || !quiet ? reply('429 Too Many Requests', 'text/plain', 429) : undefined;
    };
    await expect(install(NEXT, big(NEXT, 300))).rejects.toThrow('could not be saved');
    // The packs, and six times the refusals with those on their way, each but the first after a look.
    expect(assets().length).toBeLessThan(2 + 6 * (20 + 11) + 5 * 10);
    expect(await open('http://shop/staff')).toContain(FIRST);
  });

  it('a server that is back and says that a picture is gone: the others are saved all the same (issue #1722)', async () => {
    const { deploy, server, kept } = phone();
    const pictures = Array.from({ length: 40 }, (_, i) => `help/picture-${i}.webp`);
    const worker = await deploy(NEXT, { ...release(NEXT), optional: pictures });
    let asked = 0;
    server.fault = (path) => {
      if (!path.startsWith('/help/')) return undefined;
      if (asked++ < 22) return reply('503 Service Unavailable', 'text/plain', 503);
      return /picture-([0-9]|[12][0-9])\.webp/.test(path) ? reply('404', 'text/plain', 404) : undefined;
    };
    await worker.rest();
    expect([...kept.get(`bms-assets-${NEXT}`)!.keys()].filter((path) => path.startsWith('/help/picture-'))).toHaveLength(10);
  });

  it('errors with good answers between them do not end the saving (issue #1705)', async () => {
    const { deploy, server, files } = phone();
    await deploy(FIRST);
    const seen = new Map<string, number>();
    // The first try of every file fails, the second brings it.
    server.fault = (path) => {
      if (!path.startsWith('/assets/')) return undefined;
      const times = (seen.get(path) ?? 0) + 1;
      seen.set(path, times);
      return times === 1 ? reply('502 Bad Gateway', 'text/plain', 502) : undefined;
    };
    expect(await (await deploy(NEXT, big(NEXT, 300)))('http://shop/staff')).toContain(NEXT);
    expect(files(NEXT)).toHaveLength(304);
  });

  it('pictures that are gone from the server do not keep the phone from the others (issue #1705)', async () => {
    const { deploy, server, kept } = phone();
    const made = release(NEXT);
    const pictures = Array.from({ length: 40 }, (_, i) => `help/picture-${i}.webp`);
    server.fault = (path) => (/picture-([0-9]|[12][0-9])\.webp/.test(path) ? reply('404', 'text/plain', 404) : undefined);
    const worker = await deploy(NEXT, { ...made, optional: pictures });
    await worker.rest();
    expect([...kept.get(`bms-assets-${NEXT}`)!.keys()].filter((path) => path.startsWith('/help/picture-'))).toHaveLength(10);
  });

  it('a page that never answers is asked for again', async () => {
    const { deploy, server } = phone();
    await deploy(FIRST);
    let silent = 0;
    server.fault = (path) => (path === '/index.html' && silent < 2 ? (silent++, new Promise<Response>(() => undefined)) : undefined);
    expect(await (await deploy(NEXT))('http://shop/staff')).toContain(NEXT);
  });

  it('a line dead for good: the install ends by itself, and the old build opens', async () => {
    const { deploy, server, assets } = phone();
    const open = await deploy(FIRST);
    assets();
    server.places = 3;
    server.fault = (path) => (path.startsWith('/assets/') ? new Promise<Response>(() => undefined) : undefined);
    await expect(deploy(NEXT)).rejects.toThrow('could not be saved');
    expect(assets().length).toBeLessThan(30);
    expect(await open('http://shop/staff')).toContain(FIRST);
  });

  it('a slow line is never cut off: a file takes longer than the silence allowed, and those behind it wait their turn', async () => {
    const { deploy, server, assets } = phone();
    await deploy(FIRST);
    assets();
    server.places = 1;
    // Four pieces, each well inside the ten seconds, the whole file well past them.
    const slowly = (text: string) => basic(new Response(new ReadableStream({
      async start(body) {
        const size = Math.ceil(text.length / 4);
        for (let at = 0; at < text.length; at += size) {
          await new Promise((done) => setTimeout(done, 5_000 / FASTER));
          body.enqueue(new TextEncoder().encode(text.slice(at, at + size)));
        }
        body.close();
      },
    }), { headers: { 'Content-Type': 'text/javascript' } }));
    server.fault = (path) => {
      if (path.includes('/offline-pack-')) return reply('404', 'text/plain', 404);
      const name = /^\/assets\/(home|sell|stock|app)-/.exec(path)?.[1];
      return name ? slowly(`${name} ${NEXT}`) : undefined;
    };
    expect(await (await deploy(NEXT))('http://shop/staff')).toContain(NEXT);
    // Each asked for once.
    expect(assets().filter((path) => !path.includes('/offline-pack-'))).toHaveLength(4);
  });

  it('a full phone: the old build stays whole, and no more is fetched than could be kept', async () => {
    const { deploy, room, used, files, assets } = phone();
    const open = await deploy(FIRST);
    assets();
    room.size = used() + 2;
    await expect(deploy(NEXT)).rejects.toThrow('could not be saved');
    expect(assets().filter((path) => !path.includes('/offline-pack-'))).toEqual([]);
    expect(files(FIRST)).toHaveLength(4);
    expect(await open('http://shop/staff')).toContain(FIRST);
  });

  it('a phone full of a build older than the one in charge gives that one up for the new one', async () => {
    const { deploy, room, used, kept } = phone();
    await deploy(FIRST);
    await deploy(NEXT);
    room.size = used() + 2;
    expect(await (await deploy(LAST))('http://shop/staff')).toContain(LAST);
    expect(kept.has(`bms-assets-${FIRST}`)).toBe(false);
    expect(kept.has(`bms-assets-${NEXT}`)).toBe(true);
  });

  const caches = (kept: Map<string, unknown>) => [...kept.keys()].filter((name) => name.startsWith('bms-assets-')).map((name) => name.slice('bms-assets-'.length)).sort();
  const noPicture = (path: string) => (path.startsWith('/help/') ? reply('404', 'text/plain', 404) : undefined);

  it('a full phone, and the worker in charge misses its pictures: it takes nothing from the update that is half saved', async () => {
    const { deploy, room, used, server, files } = phone();
    server.fault = noPicture;
    const open = await deploy(FIRST);
    server.fault = (path) => (path.includes('sell') || path.includes('screens') ? down() : noPicture(path));
    await expect(deploy(NEXT)).rejects.toThrow('could not be saved');
    const half = files(NEXT);
    expect(half.length).toBeGreaterThan(1);
    server.fault = () => undefined;
    // Room for its notes and one of its two pictures.
    room.size = used() + 1;
    await open.rest();
    expect(files(NEXT)).toEqual(half);
  });

  it('nor from one that is installed and about to take over: that one opens with the data off', async () => {
    const { deploy, install, room, used, server, files } = phone();
    server.fault = noPicture;
    const old = await deploy(FIRST);
    server.served = NEXT;
    const open = await install(NEXT);
    server.fault = () => undefined;
    room.size = used() + 1;
    await old.rest();
    expect(files(NEXT)).toHaveLength(4);
    // The line drops before it takes over: nothing can be fetched again.
    server.off = true;
    await open.takeOver();
    expect(await open('http://shop/staff')).toContain(NEXT);
    expect(await open(`http://shop/assets/sell-${NEXT}.js`, 'cors')).toBe(`sell ${NEXT}`);
  });

  it('a full phone that could not note which build is in charge: the next update leaves that build alone', async () => {
    const { deploy, install, room, used, server, kept } = phone();
    await deploy(FIRST);
    server.served = NEXT;
    const open = await install(NEXT);
    room.size = used();
    await open.takeOver();
    expect(kept.get('bms-offline-status')?.get('/__bms-offline-active')?.text).toContain(FIRST);
    room.size = used() + 1;
    server.fault = (path) => (path.includes('sell') || path.includes('screens') ? down() : undefined);
    await expect(deploy(LAST)).rejects.toThrow('could not be saved');
    server.off = true;
    expect(await open('http://shop/staff')).toContain(NEXT);
    expect(await open(`http://shop/assets/sell-${NEXT}.js`, 'cors')).toBe(`sell ${NEXT}`);
  });

  it('a full phone and a worker that does not say its build: nothing goes, and the update fails', async () => {
    const { deploy, registration, room, used, kept } = phone();
    await deploy(FIRST);
    await deploy(NEXT);
    registration.active = { postMessage: () => undefined };
    room.size = used() + 2;
    await expect(deploy(LAST)).rejects.toThrow('could not be saved');
    expect(caches(kept)).toEqual([FIRST, NEXT, LAST]);
  });

  it('a full phone with one update installed and waiting: the next one takes neither that nor the build in charge', async () => {
    const { deploy, install, room, used, server, kept, files } = phone();
    await deploy(FIRST);
    server.served = NEXT;
    await install(NEXT);
    room.size = used() + 2;
    await expect(deploy(LAST)).rejects.toThrow('could not be saved');
    expect(caches(kept)).toEqual([FIRST, NEXT, LAST]);
    expect([files(FIRST).length, files(NEXT).length]).toEqual([4, 4]);
  });

  it('a phone with no room even for a note makes room first', async () => {
    const { deploy, room, used, kept } = phone();
    await deploy(FIRST);
    await deploy(NEXT);
    room.size = used();
    await deploy(LAST).then(async (open) => expect(await open('http://shop/staff')).toContain(LAST));
    expect(caches(kept)).toEqual([NEXT, LAST]);
  });

  it('a request for the page lost on a weak line is made again', async () => {
    const { deploy, server } = phone();
    await deploy(FIRST);
    let left = 2;
    server.fault = (path) => (path === '/index.html' && left-- > 0 ? down() : undefined);
    expect(await (await deploy(NEXT))('http://shop/staff')).toContain(NEXT);
  });

  it('a wrong file the page itself was given is not kept as a saved one', async () => {
    const { deploy, server, kept, files } = phone();
    const open = await deploy(FIRST);
    const path = `/assets/sell-${FIRST}.js`;
    kept.get(`bms-assets-${FIRST}`)?.delete(path);
    server.fault = (asked) => (asked === path ? reply('something else', 'text/javascript') : undefined);
    expect(await open(`http://shop${path}`, 'cors')).toBe('something else');
    await new Promise((done) => setTimeout(done, 20));
    expect(files(FIRST)).not.toContain(path);
    server.fault = () => undefined;
    expect(await open(`http://shop${path}`, 'cors')).toBe(`sell ${FIRST}`);
    await expect.poll(() => files(FIRST)).toContain(path);
  });

  // Issue #1670: the page hears of a file only once, and WebKit may remember for as long as the page lives that it did not come.
  it.each([
    ['is lost', () => Promise.reject(new TypeError('Load failed'))],
    ['comes broken', () => reply('sell', 'text/javascript')],
    ['is a page of the proxy', () => reply('<title>502</title>', 'text/html', 502)],
  ])('a file the worker does not have, whose request %s twice: the page gets it all the same, past the browser\'s cache, and it is kept', async (_, trouble) => {
    const { deploy, server, kept, files } = phone();
    const open = await deploy(FIRST);
    const path = `/assets/sell-${FIRST}.js`;
    kept.get(`bms-assets-${FIRST}`)?.delete(path);
    let left = 2;
    server.fault = (asked) => (asked === path && left-- > 0 ? trouble() : undefined);
    server.past = [];
    expect(await open(`http://shop${path}`, 'cors')).toBe(`sell ${FIRST}`);
    expect(server.past).toEqual([false, true, true]);
    await expect.poll(() => files(FIRST)).toContain(path);
  });

  it('a file that is gone is asked for once', async () => {
    const { deploy, server } = phone();
    const open = await deploy(FIRST);
    server.asked = [];
    expect(await open('http://shop/assets/gone.js', 'cors')).toBe('404');
    expect(server.asked).toEqual(['/assets/gone.js']);
  });

  it('a page whose screen did not open gets the server\'s copy, which takes the place of the one kept; the kept one stands in when none comes', async () => {
    const { deploy, server, kept } = phone();
    const open = await deploy(FIRST);
    const path = `/assets/sell-${FIRST}.js`;
    const own = kept.get(`bms-assets-${FIRST}`)!;
    own.set(path, { text: 'spoilt', type: 'text/javascript' });
    const fresh = () => open(`http://shop${path}`, 'cors', { 'Bms-Fresh': '1' });
    server.fault = () => Promise.reject(new TypeError('Load failed'));
    expect(await fresh()).toBe('spoilt');
    server.fault = () => undefined;
    expect(await fresh()).toBe(`sell ${FIRST}`);
    await expect.poll(() => own.get(path)?.text).toBe(`sell ${FIRST}`);
  });

  it('the old server answers for the page a few times during the release: the update asks again and is whole', async () => {
    const { deploy, server } = phone();
    await deploy(FIRST);
    let left = 3;
    server.fault = (path) => (path === '/index.html' && left-- > 0 ? reply(page(FIRST), 'text/html') : undefined);
    expect(await (await deploy(NEXT))('http://shop/staff')).toContain(NEXT);
  });

  it('a newer release in the middle of an install: that install fails, and the build on the phone opens', async () => {
    const { deploy, update, server } = phone();
    const open = await deploy(FIRST);
    server.served = LAST;
    await expect(update(NEXT)).rejects.toThrow();
    expect(await open('http://shop/staff')).toContain(FIRST);
  });

  it('its files taken away while it installs, as a worker from before #1541 does: it saves them again before it takes over', async () => {
    const { deploy, kept, server, files } = phone();
    await deploy(FIRST);
    let taken = false;
    server.fault = (path) => {
      if (path === `/assets/offline-pack-screens-${NEXT}.js` && !taken) taken = kept.delete(`bms-assets-${NEXT}`);
      return undefined;
    };
    expect(await (await deploy(NEXT))('http://shop/staff')).toContain(NEXT);
    expect(taken).toBe(true);
    expect(files(NEXT)).toHaveLength(4);
  });
});

describe('one worker is one build (issue #1541)', () => {
  it('the script alone, as the worker of an earlier release may import it during this one, installs nothing', () => {
    expect(() => runInNewContext(SCRIPT, { self: { BMS_BUILD: FIRST, addEventListener: () => undefined }, setTimeout })).toThrow('does not know its build');
  });

  it('says its build when the page asks', async () => {
    const { deploy } = phone();
    const said: unknown[] = [];
    await (await deploy(FIRST)).during('message', { data: { type: 'BMS_WHICH_BUILD' }, ports: [{ postMessage: (build: unknown) => void said.push(build) }] });
    expect(said).toEqual([FIRST]);
  });
});

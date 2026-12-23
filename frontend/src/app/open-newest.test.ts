import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { claimOpen, OPEN_CHECK_MS, OPEN_LIMIT_MS, openNewest, storageHolds, storesSafe, wasTried, type OpenDeps } from './open-newest';

// Issue #1425, ADR-088 amended, FR-RET-103: opening the app after a release shows the new version the first time, or else leaves the page
// exactly as it was. The decisions, the count that outlives the reload, and the worker's side (public/offline-sw.js). Builds are invented.

const OLD = '0000000000000001';
const NEW = '0000000000000002';

function memory(): Storage {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() { return m.size; },
  } as unknown as Storage;
}
const later = <T,>(value: T, ms: number) => new Promise<T>((done) => setTimeout(() => done(value), ms));
const never = <T,>() => new Promise<T>(() => undefined);

function setUp(patch: Partial<OpenDeps> = {}) {
  let covered = 0;
  const reload = vi.fn();
  const claim = vi.fn(() => true);
  const serverBuild = vi.fn(async (): Promise<string | null> => NEW);
  const deps: OpenDeps = {
    build: OLD, mayReload: () => true, tried: () => false, serverBuild, pageSafe: () => true, storesSafe: async () => true,
    prepare: async () => true, sessionSettled: async () => undefined, sessionBusy: () => false, cover: () => void covered++,
    claim, reload, now: () => Date.now(), ...patch,
  };
  return { deps, covers: () => covered, reload, claim, serverBuild };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

async function finish(deps: OpenDeps, ms = 60_000) {
  const done = openNewest(deps);
  await vi.advanceTimersByTimeAsync(ms);
  return done;
}

describe('one open of the app', () => {
  it('another build on the server: gets it ready behind the open page, covers it and reloads once', async () => {
    const { deps, covers, reload } = setUp();
    expect(await finish(deps)).toBe('reloaded');
    expect(covers()).toBe(1);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('the same build, a server that does not say, fails or never answers: the page is never covered', async () => {
    for (const serverBuild of [async () => OLD, async () => null, async () => Promise.reject(new Error('down')), () => never<string>()]) {
      const { deps, covers, reload } = setUp({ serverBuild });
      expect(await finish(deps, OPEN_CHECK_MS)).toBe('same');
      expect(covers()).toBe(0);
      expect(reload).not.toHaveBeenCalled();
    }
  });

  it('asks nothing in development, or where no reload may be made', async () => {
    for (const patch of [{ build: '' }, { mayReload: () => false }]) {
      const { deps, serverBuild } = setUp(patch);
      expect(await finish(deps)).toBe('not-asked');
      expect(serverBuild).not.toHaveBeenCalled();
    }
  });

  it('something touched or unsaved, kept on the phone, or a store that does not answer: the page is never covered', async () => {
    for (const patch of [{ pageSafe: () => false }, { storesSafe: async () => false }, { storesSafe: () => never<boolean>() }, { tried: () => true }]) {
      const { deps, covers, reload } = setUp(patch);
      expect(await finish(deps)).toBe('busy');
      expect(covers()).toBe(0);
      expect(reload).not.toHaveBeenCalled();
    }
  });

  it('a new build that is not ready within the limit: the open page is never covered, and a late answer changes nothing', async () => {
    const { deps, covers, reload } = setUp({ serverBuild: () => later<string | null>(NEW, 600), prepare: () => later(true, 2_500) });
    const done = openNewest(deps);
    await vi.advanceTimersByTimeAsync(OPEN_LIMIT_MS);
    expect(covers()).toBe(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await done).toBe('late');
    expect(reload).not.toHaveBeenCalled();
  });

  it('a server that answers with the old page after all: nothing changes', async () => {
    const { deps, covers } = setUp({ prepare: async () => false });
    expect(await finish(deps, 0)).toBe('late');
    expect(covers()).toBe(0);
  });

  it('a key pressed or a sale kept by another tab while the new build came: asked again, no reload', async () => {
    let touched = false;
    const key = setUp({ pageSafe: () => !touched, prepare: async () => (touched = true) });
    expect(await finish(key.deps)).toBe('busy');
    let asked = 0;
    const sale = setUp({ storesSafe: async () => ++asked === 1 });
    expect(await finish(sale.deps)).toBe('busy');
    for (const { covers, reload } of [key, sale]) {
      expect(covers()).toBe(0);
      expect(reload).not.toHaveBeenCalled();
    }
  });

  it('never reloads while the session is being refreshed: waits for it, and gives up at the limit', async () => {
    const waits = setUp({ sessionSettled: () => later(undefined, 800) });
    const done = openNewest(waits.deps);
    await vi.advanceTimersByTimeAsync(700);
    expect(waits.reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(await done).toBe('reloaded');
    const hung = setUp({ sessionSettled: () => never<void>() });
    expect(await finish(hung.deps, OPEN_LIMIT_MS)).toBe('late');
    const again = setUp({ sessionBusy: () => true });
    expect(await finish(again.deps)).toBe('busy');
    expect(hung.reload).not.toHaveBeenCalled();
    expect(again.reload).not.toHaveBeenCalled();
  });

  it('a reload that cannot be counted is not made', async () => {
    const { deps, covers, reload } = setUp({ claim: () => false });
    expect(await finish(deps)).toBe('not-asked');
    expect(covers()).toBe(0);
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('the count of the reload, kept in the tab', () => {
  it('one reload a minute, and never twice for one build however much later', () => {
    const tab = memory();
    expect(claimOpen(NEW, tab, 1_000_000)).toBe(true);
    expect(wasTried(NEW, tab)).toBe(true);
    expect(claimOpen('0000000000000003', tab, 1_030_000)).toBe(false);
    expect(claimOpen(NEW, tab, 9_000_000)).toBe(false);
    expect(claimOpen('0000000000000003', tab, 9_000_000)).toBe(true);
  });

  it('a storage that is refused, full, or forgets: no reload', () => {
    const full = { ...memory(), getItem: () => null, setItem: () => { throw new Error('full'); } } as unknown as Storage;
    const forgets = { ...memory(), getItem: () => null, setItem: () => undefined } as unknown as Storage;
    for (const storage of [null, full, forgets]) {
      expect(claimOpen(NEW, storage)).toBe(false);
      expect(storageHolds(false, storage)).toBe(false);
    }
  });

  it('a reloaded page that finds no mark of the page before it has a storage that does not outlive a reload', () => {
    const tab = memory();
    expect(storageHolds(true, tab)).toBe(false);
    expect(storageHolds(true, tab)).toBe(true);
    expect(storageHolds(false, memory())).toBe(true);
  });
});

describe('what is kept on the phone', () => {
  const read = (states: string[] = []) => ({ tab: memory, phone: memory, outbox: async () => states.map((state) => ({ state })) });

  it('a sale that is not sent holds the open back, whoever made it; a sent or discarded one does not', async () => {
    expect(await storesSafe(read())).toBe(true);
    expect(await storesSafe(read(['sent', 'discarded']))).toBe(true);
    for (const state of ['queued', 'sending', 'failed', 'held']) expect(await storesSafe(read(['sent', state]))).toBe(false);
  });

  it('a store that is refused or unreadable counts as work', async () => {
    const refused = () => { throw new Error('refused'); };
    expect(await storesSafe({ ...read(), tab: refused })).toBe(false);
    expect(await storesSafe({ ...read(), phone: refused })).toBe(false);
    expect(await storesSafe({ ...read(), outbox: () => Promise.reject(new Error('refused')) })).toBe(false);
  });
});

// The worker's file run as it is, with a cache and a network of the test's own.
describe('the worker (public/offline-sw.js)', () => {
  const page = (build: string) => `<meta name="bms-build" content="${build}" /><link href="/assets/a-${build}.css"><script src="/assets/a-${build}.js"></script>`;
  type Handler = (event: Record<string, unknown>) => void;

  async function worker(network: (path: string) => string | null) {
    const kept = new Map<string, Map<string, Response>>();
    const pathOf = (r: string | { url: string }) => new URL(typeof r === 'string' ? r : r.url, 'http://shop').pathname;
    const open = async (name: string) => {
      const files = kept.get(name) ?? new Map<string, Response>();
      kept.set(name, files);
      return { match: async (r: string) => files.get(pathOf(r))?.clone(), put: async (r: string, v: Response) => void files.set(pathOf(r), v), delete: async (r: string) => files.delete(pathOf(r)) };
    };
    const caches = {
      open, keys: async () => [...kept.keys()], delete: async (name: string) => kept.delete(name),
      match: async (r: string, o?: { cacheName?: string }) => {
        for (const [name, files] of kept) if (!o?.cacheName || o.cacheName === name) { const hit = files.get(pathOf(r)); if (hit) return hit.clone(); }
        return undefined;
      },
    };
    const fetched: string[] = [];
    const fetch = async (r: string | { url: string }) => {
      const path = pathOf(r);
      fetched.push(path);
      const body = network(path);
      const type = path.endsWith('.html') ? 'text/html' : 'text/javascript';
      const response = body === null ? new Response('', { status: 404 }) : new Response(body, { headers: { 'Content-Type': type } });
      const basic = (x: Response): Response => {
        const clone = x.clone.bind(x);
        return Object.defineProperties(x, { type: { value: 'basic' }, clone: { value: () => basic(clone()) } });
      };
      return basic(response);
    };
    const on = new Map<string, Handler>();
    const self = { BMS_BUILD: OLD, navigator: { onLine: true }, clients: { matchAll: async () => [] }, registration: { update: async () => undefined }, location: { origin: 'http://shop', host: 'shop' }, addEventListener: (t: string, h: Handler) => void on.set(t, h) };
    const code = readFileSync(fileURLToPath(new URL('../../public/offline-sw.js', import.meta.url)), 'utf8');
    runInNewContext(code, { self, caches, fetch, URL, Response, TypeError, setTimeout, clearTimeout, Date, console });
    await (await open(`bms-assets-${OLD}`)).put('/index.html', new Response(page(OLD)));
    return {
      fetched,
      self,
      kept,
      fire: (type: string) => on.get(type)?.({ waitUntil: () => undefined }),
      ask: (data: object) => new Promise<{ ok?: boolean; build?: string }>((resolve) => on.get('message')?.({ data, ports: [{ postMessage: resolve }], waitUntil: () => undefined })),
      navigate: async (url: string) => {
        let answer: Promise<Response> | undefined;
        on.get('fetch')?.({ request: { method: 'GET', mode: 'navigate', url }, respondWith: (r: Promise<Response>) => (answer = r), stopImmediatePropagation: () => undefined, waitUntil: () => undefined });
        return (await (await answer)?.text()) ?? '';
      },
    };
  }
  // Sell needs its own file beside the page's; a sale by number is an address with a parameter.
  const list = (build: string) => JSON.stringify({ build, files: [`assets/a-${build}.js`, `assets/a-${build}.css`, `assets/sell-${build}.js`, `assets/one-${build}.js`], always: [0, 1], screens: { '/staff/retail/sale': [2], '/staff/retail/sales/$saleId': [3], '/staff': [] } });
  const serving = (build: string) => (path: string) => (path === '/index.html' ? page(build) : path === '/screen-files.json' ? list(build) : path.includes(build) ? 'file' : null);
  const url = 'http://shop/staff/retail/sale?item=a';
  const open = { type: 'BMS_OPEN_BUILD', build: NEW, urls: [url], within: 3_000 };

  it('opens the address only once all its files are saved, again on a refresh, and leaves other screens to its own build', async () => {
    const sw = await worker(serving(NEW));
    expect(await sw.navigate(url)).toContain(OLD);
    expect(await sw.ask(open)).toEqual({ ok: true });
    expect(sw.fetched).toEqual(expect.arrayContaining([`/assets/a-${NEW}.js`, `/assets/a-${NEW}.css`, `/assets/sell-${NEW}.js`]));
    expect(sw.fetched).not.toContain(`/assets/one-${NEW}.js`);
    expect(await sw.navigate(`${url}#row`)).toContain(NEW);
    expect(await sw.navigate(url)).toContain(NEW);
    expect(await sw.navigate('http://shop/staff/retail/sale')).toContain(NEW);
    for (const other of ['/staff/retail/sales/7', '/staff?start=main', '/', '/staff/unknown']) expect(await sw.navigate(`http://shop${other}`)).toContain(OLD);
  });

  it('offline, and after Load the page again, its own complete build opens', async () => {
    const sw = await worker(serving(NEW));
    await sw.ask(open);
    sw.self.navigator.onLine = false;
    expect(await sw.navigate(url)).toContain(OLD);
    sw.self.navigator.onLine = true;
    expect(await sw.navigate(url)).toContain(NEW);
    expect(await sw.ask({ type: 'BMS_OPEN_SAVED' })).toEqual({ ok: true });
    expect(await sw.navigate(url)).toContain(OLD);
  });

  it('says no and opens nothing when the server is in the middle of the release, the screen\'s file is missing, or the address is not known', async () => {
    const missing = (path: string) => (path.startsWith('/assets/sell') ? null : serving(NEW)(path));
    const half = (path: string) => serving(path === '/index.html' ? OLD : NEW)(path);
    for (const [network, urls] of [[serving(OLD), [url]], [half, [url]], [missing, [url]], [serving(NEW), ['http://shop/staff/unknown']]] as const) {
      const sw = await worker(network);
      expect(await sw.ask({ ...open, urls })).toEqual({ ok: false });
      expect(await sw.navigate(urls[0])).toContain(OLD);
    }
  });

  it('out of time: nothing opens and no further file is asked for, and the next open goes on from there', async () => {
    const sw = await worker(serving(NEW));
    expect(await sw.ask({ ...open, within: 0 })).toEqual({ ok: false });
    expect(sw.fetched.filter((path) => path.startsWith('/assets/'))).toEqual([]);
    expect(await sw.navigate(url)).toContain(OLD);
    expect(await sw.ask(open)).toEqual({ ok: true });
    expect(await sw.navigate(url)).toContain(NEW);
    const before = sw.fetched.length;
    expect(await sw.ask(open)).toEqual({ ok: true });
    expect(sw.fetched).toHaveLength(before);
  });

  it('two tabs opened together both get the new build; a later release takes its place, and a worker that takes over clears them', async () => {
    const later = '0000000000000004';
    let build = NEW;
    const sw = await worker((path) => serving(build)(path));
    const sale = 'http://shop/staff/retail/sales/7';
    expect(await Promise.all([sw.ask(open), sw.ask({ ...open, urls: [sale] })])).toEqual([{ ok: true }, { ok: true }]);
    expect(await sw.navigate(url)).toContain(NEW);
    expect(await sw.navigate(sale)).toContain(NEW);
    build = later;
    expect(await sw.ask({ ...open, build: later })).toEqual({ ok: true });
    expect(await sw.navigate(url)).toContain(later);
    expect([...sw.kept.keys()].filter((n) => n.startsWith('bms-next-'))).toEqual([`bms-next-${later}`]);
    sw.fire('activate');
    await vi.advanceTimersByTimeAsync(0);
    expect([...sw.kept.keys()].filter((n) => n.startsWith('bms-next-'))).toEqual([]);
  });

  it('names its own build when asked', async () => {
    expect(await (await worker(serving(NEW))).ask({ type: 'BMS_WHICH_BUILD' })).toEqual({ build: OLD });
  });
});

// The build's own list (vite.config.ts, offlineFiles), from a bundle of the test's own: CI checks the real one (check-help-precache.mjs).
describe('the list of each screen\'s files', () => {
  it('holds a screen\'s own files and its layouts\', without those every page has', async () => {
    const { offlineFiles } = await import('../../vite.config');
    const src = fileURLToPath(new URL('../', import.meta.url));
    const chunk = (fileName: string, module: string, imports: string[] = [], isEntry = false) => [fileName, { type: 'chunk', fileName, isEntry, imports, moduleIds: [`${src}${module}.tsx`], facadeModuleId: `${src}${module}.tsx`, viteMetadata: { importedCss: new Set([`${fileName}.css`]) } }];
    const bundle = Object.fromEntries([
      chunk('assets/main.js', 'main', ['assets/kit.js'], true), chunk('assets/kit.js', 'kit'), chunk('assets/context.js', 'offline/offline-context'),
      chunk('assets/staff.js', 'areas/staff/route', ['assets/kit.js']), chunk('assets/sale.js', 'areas/staff/retail/sale', ['assets/kit.js', 'assets/money.js']), chunk('assets/money.js', 'money'),
    ]) as Record<string, unknown>;
    const out = new Map<string, string>();
    const plugin = offlineFiles() as unknown as { generateBundle: (this: object, o: object, b: object) => void };
    plugin.generateBundle.call({
      emitFile: (f: { fileName: string; source: string }) => void out.set(f.fileName, f.source),
      getModuleInfo: (id: string) => ({ dynamicallyImportedIds: id.endsWith('main.tsx') ? [`${src}offline/offline-context.tsx`] : [] }),
    }, {}, bundle);
    const made = JSON.parse(out.get('screen-files.json') ?? '{}') as { build: string; files: string[]; always: number[]; screens: Record<string, number[]> };
    const names = (all: number[] | undefined) => all?.map((n) => made.files[n]).filter((n) => n?.endsWith('.js')).sort();
    expect(names(made.always)).toEqual(['assets/context.js', 'assets/kit.js', 'assets/main.js']);
    expect(names(made.screens['/staff/retail/sale'])).toEqual(['assets/money.js', 'assets/sale.js', 'assets/staff.js']);
    // A screen whose file is not in the bundle is left out rather than called ready.
    expect(made.screens['/staff/more']).toBeUndefined();
    expect(JSON.parse(out.get('app-build.json') ?? '{}')).toEqual({ build: made.build });
  });
});

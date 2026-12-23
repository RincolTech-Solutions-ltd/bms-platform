// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Issue #1425, ADR-088 amended, FR-RET-103, in a page: the loading screen, the address kept, the forms' own stores, and
// the way back to the saved build. Builds and names are invented.

const OLD = '0000000000000001';
const NEW = '0000000000000002';
const NOTICE = 'A new version is ready. It starts when you are not busy.';
const REAL_LOCATION = Object.getOwnPropertyDescriptor(window, 'location')!;
const START = Date.parse('2026-12-23T06:00:00Z');

const reload = vi.fn();
let server: { says: string | null; sends: string; items: { state: string }[] };
let removers: (() => void)[] = [];

vi.mock('../offline/store', () => ({ deviceStore: () => ({ allOutbox: async () => server.items }) }));

function openAt(address: string) {
  window.history.replaceState(null, '', address);
  const real = window.location;
  // Every read goes to the real address, so a replaceState shows; only the reload is the test's.
  const stand = new Proxy({}, { get: (_t, key) => (key === 'reload' ? reload : key === 'toString' ? () => real.href : Reflect.get(real, key))});
  Object.defineProperty(window, 'location', { configurable: true, value: stand });
}

function browserWith(kind: { answer: (message: { type: string }) => object | null }) {
  const active = {
    postMessage: (message: { type: string }, [port]: MessagePort[]) => {
      const said = kind.answer(message);
      if (said) port?.postMessage(said);
    },
  };
  Object.defineProperty(window.navigator, 'serviceWorker', {
    configurable: true,
    value: { controller: active, getRegistration: async () => ({ active, update: async () => undefined }), getRegistrations: async () => [], addEventListener: () => undefined, removeEventListener: () => undefined },
  });
}

async function start() {
  const layer = await import('./auto-update');
  const open = await import('./open-newest');
  render(<layer.AutoUpdateLayer />);
  layer.startAutoUpdate();
  open.startOpenNewest();
  return { ...layer, ...open };
}
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
function show(state: 'hidden' | 'visible') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ now: START });
  reload.mockReset();
  sessionStorage.clear();
  localStorage.clear();
  document.head.innerHTML = `<meta name="bms-build" content="${OLD}">`;
  server = { says: OLD, sends: OLD, items: [] };
  vi.stubGlobal('fetch', async (path: string) => {
    if (path === '/app-build.json') return server.says ? new Response(JSON.stringify({ build: server.says })) : new Response('<html>');
    if (path === '/index.html') return new Response(`<meta name="bms-build" content="${server.sends}" /><script src="/assets/a.js"></script>`);
    return new Response('file');
  });
  // The listeners a page adds to the document go with it; here the document stays, so they are taken off.
  const add = document.addEventListener.bind(document);
  vi.spyOn(document, 'addEventListener').mockImplementation((type: string, fn: EventListenerOrEventListenerObject, o?: boolean | AddEventListenerOptions) => {
    add(type, fn, o);
    removers.push(() => document.removeEventListener(type, fn, o));
  });
  openAt('/staff/retail/sales?q=a#row');
});

afterEach(() => {
  cleanup();
  removers.forEach((r) => r());
  removers = [];
  Object.defineProperty(window, 'location', REAL_LOCATION);
  Reflect.deleteProperty(document, 'visibilityState');
  Reflect.deleteProperty(window.navigator, 'serviceWorker');
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const deploy = () => void Object.assign(server, { says: NEW, sends: NEW });

describe('a cold open with the worker in charge', () => {
  it('reloads once, under the loading screen, at the address that was opened', async () => {
    deploy();
    const asked: object[] = [];
    browserWith({ answer: (m) => (asked.push(m), { ok: true }) });
    const opened = start();
    // The app sent the person to sign in, or took a token out of the address, before the answer came.
    await opened;
    window.history.replaceState(null, '', '/sign-in');
    await pass(100);
    expect(document.querySelector('.app-opening')?.textContent).toBe('Loading');
    expect(asked).toContainEqual(expect.objectContaining({ type: 'BMS_OPEN_BUILD', build: NEW, urls: [expect.stringMatching(/\/staff\/retail\/sales\?q=a$/), expect.stringMatching(/\/sign-in$/)] }));
    expect(window.location.href).toMatch(/\/staff\/retail\/sales\?q=a#row$/);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('a worker from before this change never answers: the open page is never covered', async () => {
    deploy();
    browserWith({ answer: () => null });
    await start();
    for (let i = 0; i < 40; i++) {
      await pass(100);
      expect(document.querySelector('.app-opening')).toBeNull();
    }
    expect(reload).not.toHaveBeenCalled();
  });

  it('a touch before the answer: no cover and no reload', async () => {
    deploy();
    browserWith({ answer: () => ({ ok: true }) });
    await start();
    fireEvent.pointerDown(document.body);
    await pass(5_000);
    expect(document.querySelector('.app-opening')).toBeNull();
    expect(reload).not.toHaveBeenCalled();
  });

  it('a page already reloaded for this build is not reloaded again, by this path, however often it opens', async () => {
    deploy();
    browserWith({ answer: () => ({ ok: true }) });
    sessionStorage.setItem('bms.openTried', JSON.stringify([NEW]));
    await start();
    await pass(5_000);
    expect(reload).not.toHaveBeenCalled();
  });

  it('a page opened ahead of its worker says nothing when that worker takes over; a page of an older build does', async () => {
    let build = NEW;
    browserWith({ answer: (m) => (m.type === 'BMS_WHICH_BUILD' ? { build } : null) });
    const { workerTookOver } = await start();
    await pass(10);
    build = OLD;
    void workerTookOver();
    await pass(10);
    expect(screen.queryByText(NOTICE)).toBeNull();
    build = '0000000000000003';
    void workerTookOver();
    await pass(10);
    expect(screen.getByText(NOTICE)).toBeTruthy();
  });

  it('the main address waits for the person\'s own screen, whose files are the ones asked for', async () => {
    const loader = document.body.appendChild(document.createElement('div'));
    loader.className = 'brand-loader';
    openAt('/staff?start=main');
    deploy();
    const asked: { type: string; urls?: string[] }[] = [];
    browserWith({ answer: (m) => (asked.push(m), { ok: true }) });
    await start();
    await pass(400);
    expect(asked.filter((m) => m.type === 'BMS_OPEN_BUILD')).toEqual([]);
    loader.remove();
    window.history.replaceState(null, '', '/staff/retail');
    await pass(400);
    expect(asked.find((m) => m.type === 'BMS_OPEN_BUILD')?.urls).toEqual([expect.stringMatching(/\/staff\?start=main$/), expect.stringMatching(/\/staff\/retail$/)]);
    expect(window.location.search).toBe('?start=main');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('back after hours with something typed and left in a field: nothing reloads; a field that closed with its screen holds nothing', async () => {
    browserWith({ answer: () => ({ ok: true }) });
    const field = document.body.appendChild(document.createElement('input'));
    await start();
    const night = async () => {
      act(() => show('hidden'));
      vi.setSystemTime(Date.now() + 9 * 3_600_000);
      act(() => show('visible'));
      await pass(500);
    };
    fireEvent.input(field, { target: { value: 'half a name' } });
    deploy();
    await night();
    expect(reload).not.toHaveBeenCalled();
    field.remove();
    await night();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe('Load the page again with the data off (review of #1427)', () => {
  const offline = () => Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false });
  afterEach(() => void Reflect.deleteProperty(window.navigator, 'onLine'));

  it('a page whose build the worker does not hold opens the saved build, from both screens', async () => {
    offline();
    const asked: string[] = [];
    browserWith({ answer: (m) => (asked.push(m.type), m.type === 'BMS_WHICH_BUILD' ? { build: NEW } : { ok: true }) });
    const { ScreenNotSaved, RouteError } = await import('./stale-app');
    for (const view of [<ScreenNotSaved key="a" />, <RouteError key="b" {...({ error: new Error('Importing a module script failed.') } as unknown as Parameters<typeof RouteError>[0])} />]) {
      reload.mockReset();
      const { unmount } = render(view);
      fireEvent.click(screen.getByRole('button', { name: 'Load the page again' }));
      await pass(10);
      expect(reload).toHaveBeenCalledTimes(1);
      unmount();
    }
    expect(asked).toEqual(['BMS_WHICH_BUILD', 'BMS_OPEN_SAVED', 'BMS_WHICH_BUILD', 'BMS_OPEN_SAVED']);
  });

  it('nothing reloads when the worker holds this very build, has none, or never answers', async () => {
    offline();
    const { loadFreshApp } = await import('./stale-app');
    for (const answer of [() => ({ build: OLD, ok: true }), (m: { type: string }) => (m.type === 'BMS_WHICH_BUILD' ? { build: NEW } : { ok: false }), () => null]) {
      browserWith({ answer });
      const done = loadFreshApp(reload);
      await pass(3_000);
      expect(await done).toBe('offline');
    }
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('the stores of the forms, filled by their own code (a renamed key fails here)', () => {
  it('a cart or money form with changes, and one whose request went out', async () => {
    const { draftKept } = await import('./open-newest');
    const { usePersistedDraft, saveDraft } = await import('../areas/staff/retail/idempotency');
    const form = renderHook(() => usePersistedDraft('sale', { lines: [] as string[] }));
    expect(draftKept(sessionStorage)).toBe(false);
    act(() => form.result.current.setDraft({ lines: ['p1'] }));
    expect(draftKept(sessionStorage)).toBe(true);
    act(() => form.result.current.discard());
    expect(draftKept(sessionStorage)).toBe(false);
    saveDraft(sessionStorage, 'expense', { key: 'k', draft: {}, sent: '2026-12-22' });
    expect(draftKept(sessionStorage)).toBe(true);
  });

  it('an unfinished member form, and a count in progress but not a finished one', async () => {
    const { phoneWorkKept } = await import('./open-newest');
    const { keptKey, writeKept } = await import('../areas/staff/lending/kept-form');
    const { countKey, writeCount } = await import('../areas/staff/retail/count-save-state');
    const count = { counts: {}, packCounts: {}, listed: [], done: [], at: {} };
    writeCount(countKey('shop', 'b1', 'u1'), count);
    expect(phoneWorkKept(localStorage)).toBe(false);
    writeCount(countKey('shop', 'b1', 'u1'), { ...count, counts: { p1: '4' } });
    expect(phoneWorkKept(localStorage)).toBe(true);
    localStorage.clear();
    writeKept(localStorage, keptKey('shop', 'u1', 'member'), { name: 'Test Borrower 01' });
    expect(phoneWorkKept(localStorage)).toBe(true);
  });
});

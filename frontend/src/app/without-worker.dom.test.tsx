// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Issue #1425, ADR-088 decision 5, FR-RET-103: a browser with no service worker at all (Chrome on an iPhone), or one that never registers,
// is told of a new version and gets it at the safe moments of #1031, never under the person's hands. Builds are invented.

const OLD = '0000000000000001';
const NEW = '0000000000000002';
const NOTICE = 'A new version is ready. It starts when you are not busy.';
const UPDATING = 'Updating the app';
const REAL_LOCATION = Object.getOwnPropertyDescriptor(window, 'location')!;
const MINUTE = 60_000;

const reload = vi.fn();
let server: { says: string | null; sends: string; slow: number; down: number };
let outbox: { state: string }[];
let removers: (() => void)[] = [];

vi.mock('../offline/store', () => ({ deviceStore: () => ({ allOutbox: async () => outbox }) }));

const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const deploy = () => void Object.assign(server, { says: NEW, sends: NEW });
const notice = () => screen.queryByText(NOTICE);

function see(state: 'hidden' | 'visible') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
}

/** The phone is away and its timers sleep, as iOS puts a tab in the background to sleep. */
function away(ms: number) {
  see('hidden');
  vi.setSystemTime(Date.now() + ms);
}

async function start() {
  const layer = await import('./auto-update');
  const { startWithoutWorker } = await import('./without-worker');
  render(<layer.AutoUpdateLayer />);
  startWithoutWorker();
  layer.startAutoUpdate();
  await pass(1_000);
  return layer.updater;
}
/** A tab that already shows the notice, as after the 15-minute check. */
async function told() {
  const updater = await start();
  deploy();
  await pass(15 * MINUTE);
  expect(notice()).toBeTruthy();
  return updater;
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ now: Date.parse('2026-12-23T06:00:00Z') });
  vi.stubEnv('VITE_BMS_BUILD', 'sha-old0001');
  reload.mockReset();
  sessionStorage.clear();
  outbox = [];
  server = { says: OLD, sends: OLD, slow: 0, down: 0 };
  document.head.innerHTML = `<meta name="bms-build" content="${OLD}">`;
  vi.stubGlobal('fetch', async (path: string) => {
    if (server.slow) await new Promise((done) => setTimeout(done, server.slow));
    if (server.down > 0) {
      server.down--;
      throw new TypeError('Load failed');
    }
    if (path === '/app-build.json') return new Response(server.says ? JSON.stringify({ build: server.says }) : '<html>');
    return new Response(`<meta name="bms-build" content="${server.sends}" />`);
  });
  Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, reload } });
  // A page's listeners go with it; here the document stays, so they are taken off.
  const add = document.addEventListener.bind(document);
  vi.spyOn(document, 'addEventListener').mockImplementation((type: string, fn: EventListenerOrEventListenerObject, o?: boolean | AddEventListenerOptions) => {
    add(type, fn, o);
    removers.push(() => document.removeEventListener(type, fn, o));
  });
});

afterEach(() => {
  cleanup();
  removers.forEach((r) => r());
  removers = [];
  Object.defineProperty(window, 'location', REAL_LOCATION);
  Reflect.deleteProperty(document, 'visibilityState');
  Reflect.deleteProperty(window.navigator, 'serviceWorker');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe.each(['none', 'never registers'])('a browser where the service worker is: %s', (kind) => {
  beforeEach(() => {
    if (kind === 'none') return;
    Object.defineProperty(window.navigator, 'serviceWorker', { configurable: true, value: { controller: null, getRegistration: async () => undefined, register: async () => Promise.reject(new TypeError('refused')) } });
  });

  it('a tab from last night gets the new version as the person comes back to it', async () => {
    await start();
    away(9 * 60 * MINUTE);
    deploy();
    see('visible');
    await pass(100);
    expect(screen.getByText(UPDATING)).toBeTruthy();
    await pass(1_200);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('the first request of a phone that just woke fails: asked again', async () => {
    await start();
    away(9 * 60 * MINUTE);
    deploy();
    server.down = 1;
    see('visible');
    await pass(2_500);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('an API answer naming another build shows the notice; three quiet minutes apply it, two do not', async () => {
    const updater = await start();
    await pass(MINUTE);
    deploy();
    updater.serverBuild('sha-new0002');
    await pass(100);
    expect(notice()).toBeTruthy();
    await pass(2 * MINUTE);
    expect(reload).not.toHaveBeenCalled();
    await pass(MINUTE + 1_300);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('the 15-minute check shows the notice, and Update now applies it', async () => {
    await told();
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Update now' }));
    fireEvent.click(screen.getByRole('button', { name: 'Update now' }));
    await pass(1_300);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe('never under the person\'s hands', () => {
  it.each(['pointerDown', 'touchStart', 'keyDown', 'scroll'] as const)('back on a slow link, then a %s before the server answers: no toast and no reload', async (what) => {
    await told();
    away(10 * MINUTE);
    server.slow = 1_500;
    see('visible');
    await pass(1_000);
    fireEvent[what](document.body);
    await pass(10_000);
    expect(screen.queryByText(UPDATING)).toBeNull();
    expect(notice()).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
  });

  it('a tap while the toast shows calls it off; the notice stays and the next quiet three minutes apply it', async () => {
    await told();
    see('hidden');
    await pass(100);
    expect(screen.getByText(UPDATING)).toBeTruthy();
    fireEvent.pointerDown(document.body);
    await pass(5_000);
    expect(reload).not.toHaveBeenCalled();
    expect(notice()).toBeTruthy();
    await pass(3 * MINUTE + 1_300);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('a new version found only after the person started tapping waits, with the notice', async () => {
    await start();
    away(9 * 60 * MINUTE);
    deploy();
    server.slow = 800;
    see('visible');
    await pass(500);
    fireEvent.pointerDown(document.body);
    await pass(5_000);
    expect(notice()).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
  });

  it('the phone sleeps while the server is asked, then the person is back: asked anew, one reload', async () => {
    await told();
    server.slow = 60 * MINUTE;
    away(0);
    await pass(100);
    server.slow = 0;
    see('visible');
    await pass(1_300);
    expect(reload).toHaveBeenCalledTimes(1);
    await pass(10 * MINUTE);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('a cart or a one-time link page holds every safe moment', async () => {
    const updater = await told();
    const { setUnsavedWork } = await import('./unsaved-work');
    act(() => setUnsavedWork('cart', true));
    see('hidden');
    see('visible');
    expect(updater.trySoon()).toBe('busy');
    await pass(4 * MINUTE);
    expect(reload).not.toHaveBeenCalled();
    act(() => setUnsavedWork('cart', false));
  });
});

describe('one automatic try for each build', () => {
  /** The page after a reload that changed nothing: a new page in the same tab. */
  async function again() {
    cleanup();
    removers.forEach((r) => r());
    removers = [];
    vi.resetModules();
    const now = Date.now();
    vi.clearAllTimers();
    vi.setSystemTime(now); // clearing winds the clock back
    return start();
  }

  it('a page that comes back old is not reloaded for that build again, at any safe moment; Update now still tries, and the next release goes by itself', async () => {
    await told();
    see('hidden');
    await pass(1_300);
    expect(reload).toHaveBeenCalledTimes(1);
    const updater = await again();
    updater.serverBuild('sha-new0002');
    await pass(2 * MINUTE);
    expect(notice()).toBeTruthy();
    see('hidden');
    await pass(2_000);
    see('visible');
    await pass(20 * MINUTE);
    expect(reload).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Update now' }));
    await pass(1_300);
    expect(reload).toHaveBeenCalledTimes(2);
    await again();
    Object.assign(server, { says: '0000000000000003', sends: '0000000000000003' });
    await pass(19 * MINUTE);
    expect(reload).toHaveBeenCalledTimes(3);
  });

  // Issue #1607: the minute between two loads is an old mark written over, which a full storage takes; the build's own mark is new.
  it.each([['refuses it aloud', false], ['says nothing', true]])('a full storage that takes no new mark (%s): no load by itself, page after page; Update now loads', async (_what, silent) => {
    sessionStorage.setItem('bms.staleReloadAt', '1000000000000');
    const real = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (value.length <= (this.getItem(key) ?? '').length) return real.call(this, key, value);
      if (!silent) throw new DOMException('full', 'QuotaExceededError');
    });
    for (let page = 0; page < 4; page++) {
      await (page === 0 ? told() : again());
      await pass(16 * MINUTE);
      see('hidden');
      await pass(2_000);
      see('visible');
      await pass(5 * MINUTE);
      expect(reload).not.toHaveBeenCalled();
    }
    expect(notice()).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Update now' }));
    await pass(1_300);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe('what is on its way or shown once', () => {
  it('a photo or feedback being sent holds the reload as the person leaves, and lets it go after', async () => {
    await told();
    const { postFile } = await import('../api/lending-forms');
    const { sendFeedback } = await import('../api/feedback');
    const sent: { onload?: () => void }[] = [];
    vi.stubGlobal('XMLHttpRequest', class {
      upload = {};
      status = 201;
      responseText = '{}';
      onload?: () => void;
      open() {}
      setRequestHeader() {}
      send() { sent.push(this); }
    });
    const upload = postFile('/api/v1/retail/products/p1/photo', new Blob(['x']), 'x.jpg', {});
    see('hidden');
    await pass(5_000);
    expect(reload).not.toHaveBeenCalled();
    sent[0]?.onload?.();
    await upload;
    const site = globalThis.fetch;
    let answer: (r: Response) => void = () => undefined;
    vi.stubGlobal('fetch', (path: string) => (path === '/api/v1/feedback' ? new Promise<Response>((done) => (answer = done)) : site(path)));
    const feedback = sendFeedback({ kind: 'idea', message: 'Test' });
    see('hidden');
    await pass(5_000);
    expect(reload).not.toHaveBeenCalled();
    answer(new Response('{}'));
    await feedback;
    see('hidden');
    await pass(1_300);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('a tap on another toast calls the reload off, a second tap on the notice does not', async () => {
    await told();
    const other = document.body.appendChild(document.createElement('div'));
    other.className = 'toast';
    server.slow = 500;
    see('hidden');
    fireEvent.pointerDown(other);
    await pass(5_000);
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Update now' }));
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Update now' }));
    await pass(3_000);
    expect(reload).toHaveBeenCalledTimes(1);
    other.remove();
  });
});

describe('Update now says what happened', () => {
  const tap = () => fireEvent.click(screen.getByRole('button', { name: 'Update now' }));

  it('a sale waiting to be sent, then no answer from the server, then it goes', async () => {
    await told();
    outbox = [{ state: 'queued' }];
    tap();
    await pass(100);
    expect(screen.getByText('Something is still being sent. The new version starts after that.')).toBeTruthy();
    await pass(5_000);
    outbox = [{ state: 'sent' }, { state: 'failed' }];
    server.slow = 20_000;
    tap();
    expect(screen.getByText('It will start in a moment.')).toBeTruthy();
    await pass(5_100);
    expect(screen.getByText('The new version did not load. Try again in a minute.')).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
    server.slow = 0;
    tap();
    await pass(1_300);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('work started while it was asked is said as such', async () => {
    await told();
    server.slow = 1_000;
    tap();
    fireEvent.keyDown(document.body);
    await pass(2_100);
    expect(screen.getByText('Finish what you are doing first.')).toBeTruthy();
  });
});

describe('nothing is said that is not so', () => {
  it('in the middle of a release, on a server from before this change, and in development', async () => {
    const updater = await start();
    for (const now of [{ says: NEW, sends: OLD }, { says: null, sends: OLD }, { says: OLD, sends: NEW }]) {
      Object.assign(server, now);
      await pass(MINUTE);
      updater.serverBuild('sha-new0002');
      await pass(3_000);
      expect(notice()).toBeNull();
    }
    document.head.innerHTML = '';
    deploy();
    await pass(15 * MINUTE);
    expect(notice()).toBeNull();
  });

  it('a browser that does have a worker is asked for its update, and its server is asked nothing', async () => {
    const update = vi.fn(async () => undefined);
    Object.defineProperty(window.navigator, 'serviceWorker', { configurable: true, value: { controller: {}, getRegistration: async () => ({ active: { state: 'activated' }, update }) } });
    await start();
    deploy();
    await pass(15 * MINUTE);
    expect(update).toHaveBeenCalled();
    expect(notice()).toBeNull();
  });
});

describe('a worker whose first install failed', () => {
  // As the standard has it: the browser drops the registration, so there is none to find, and update() on the one the page holds is refused.
  function dropped(register: () => Promise<unknown>) {
    const held = { update: async () => Promise.reject(new DOMException('no worker', 'InvalidStateError')) } as unknown as ServiceWorkerRegistration;
    const sw = { controller: null as unknown, getRegistration: async (): Promise<unknown> => undefined, register: vi.fn(register) };
    Object.defineProperty(window.navigator, 'serviceWorker', { configurable: true, value: sw });
    return { held, sw };
  }

  it('the tab is told of a new version, and the worker is registered again once an hour at most while it keeps failing', async () => {
    const { held, sw } = dropped(async () => Promise.reject(new TypeError('no room')));
    (await import('./auto-update')).setWorkerRegistration(held);
    await told();
    expect(sw.register).not.toHaveBeenCalled();
    act(() => void window.dispatchEvent(new Event('online')));
    await pass(46 * MINUTE);
    expect(sw.register).toHaveBeenCalledTimes(1);
    expect(sw.register).toHaveBeenCalledWith('/sw.js', { scope: '/' });
    for (let i = 0; i < 5; i++) {
      see('hidden');
      see('visible');
      await pass(2 * MINUTE);
    }
    expect(sw.register).toHaveBeenCalledTimes(1);
    await pass(61 * MINUTE);
    expect(sw.register).toHaveBeenCalledTimes(2);
  });

  it('back in after the second try, its later updates are announced as any worker\'s', async () => {
    const worker = () => Object.assign(new EventTarget(), { state: 'installing' });
    const registration = Object.assign(new EventTarget(), { installing: worker() as ReturnType<typeof worker> | null, active: null as unknown, update: vi.fn(async () => undefined) });
    const { held, sw } = dropped(async () => registration);
    (await import('./auto-update')).setWorkerRegistration(held);
    await start();
    await pass(75 * MINUTE);
    expect(sw.register).toHaveBeenCalledTimes(1);
    // The first install ends and takes charge: nothing to announce. The next release's worker takes over from it.
    const first = registration.installing!;
    registration.dispatchEvent(new Event('updatefound'));
    first.state = 'activated';
    first.dispatchEvent(new Event('statechange'));
    Object.assign(registration, { active: first, installing: null });
    sw.controller = first;
    expect(notice()).toBeNull();
    await pass(16 * MINUTE);
    expect(registration.update).toHaveBeenCalled();
    const next = worker();
    registration.installing = next;
    act(() => {
      registration.dispatchEvent(new Event('updatefound'));
      next.state = 'activated';
      next.dispatchEvent(new Event('statechange'));
    });
    expect(notice()).toBeTruthy();
  });

  it('one still installing is left to its own way', async () => {
    const update = vi.fn(async () => undefined);
    const registration = { installing: { state: 'installing' }, update } as unknown as ServiceWorkerRegistration;
    Object.defineProperty(window.navigator, 'serviceWorker', { configurable: true, value: { controller: null, getRegistration: async () => registration } });
    await start();
    deploy();
    await pass(15 * MINUTE);
    expect(update).toHaveBeenCalled();
    expect(notice()).toBeNull();
  });
});

describe('a release that is taken back', () => {
  it('a tab on the withdrawn build is told of the one before it and goes back', async () => {
    document.head.innerHTML = `<meta name="bms-build" content="${NEW}">`;
    Object.assign(server, { says: NEW, sends: NEW });
    // This tab came to the withdrawn build by itself.
    sessionStorage.setItem('bms.triedBuild', NEW);
    await start();
    Object.assign(server, { says: OLD, sends: OLD });
    await pass(15 * MINUTE);
    expect(notice()).toBeTruthy();
    see('hidden');
    await pass(1_300);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe('the pages of a one-time link', () => {
  it.each(['../areas/auth/reset-password', '../areas/auth/accept-invitation'])('%s is never reloaded by itself', async (file) => {
    const { hasUnsavedWork } = await import('./unsaved-work');
    vi.doMock('@tanstack/react-router', async (real) => ({ ...(await real<object>()), useNavigate: () => () => undefined, Link: () => null }));
    const { Route } = (await import(/* @vite-ignore */ file)) as { Route: { options: { component: React.ComponentType } } };
    const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
    const Page = Route.options.component;
    const view = render(<QueryClientProvider client={new QueryClient()}><Page /></QueryClientProvider>);
    expect(hasUnsavedWork()).toBe(true);
    view.unmount();
    expect(hasUnsavedWork()).toBe(false);
    vi.doUnmock('@tanstack/react-router');
  });
});

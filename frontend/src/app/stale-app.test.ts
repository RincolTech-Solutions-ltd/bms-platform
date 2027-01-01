import { afterEach, describe, expect, it, vi } from 'vitest';
import { claimReload, isStaleAppError, loadFreshApp, OFFLINE_MESSAGE } from './stale-app';
import * as updateProgress from './update-progress';

// #491: a phone still on the app from before a deploy tapped a Home card and got the raw
// "Importing a module script failed." The app now loads itself again, once a minute at most,
// and never reloads when it cannot count the reloads.

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) } as unknown as Storage;
};
const blocked = {
  getItem: () => {
    throw new DOMException('denied', 'SecurityError');
  },
  setItem: () => {
    throw new DOMException('denied', 'SecurityError');
  },
} as unknown as Storage;
const forgetful = { getItem: () => null, setItem: () => undefined } as unknown as Storage;

describe('stale app after a deploy', () => {
  it('knows the browsers\' words for a screen file that is gone', () => {
    expect(isStaleAppError(new TypeError('Importing a module script failed.'))).toBe(true);
    expect(isStaleAppError(new TypeError('Failed to fetch dynamically imported module: https://x/assets/stock-abc.js'))).toBe(true);
    expect(isStaleAppError(new Error('error loading dynamically imported module'))).toBe(true);
    expect(isStaleAppError(new TypeError("'text/html' is not a valid JavaScript MIME type."))).toBe(true);
    expect(isStaleAppError(new Error('Request failed with status 500'))).toBe(false);
    expect(isStaleAppError(undefined)).toBe(false);
  });

  it('one reload can be claimed, then none within a minute', () => {
    const storage = memory();
    expect(claimReload(1_000, storage)).toBe(true);
    expect(claimReload(30_000, storage)).toBe(false);
    expect(claimReload(62_000, storage)).toBe(true);
  });

  it('none can be claimed when the browser refuses storage, so it cannot loop', () => {
    expect(claimReload(1_000, null)).toBe(false);
    expect(claimReload(1_000, blocked)).toBe(false);
    expect(claimReload(1_000, forgetful)).toBe(false);
  });
});

describe('loading the fresh app', () => {
  afterEach(() => vi.unstubAllGlobals());

  // A phone with one registration. `next` is the new worker update() finds, if any; firing `controllerchange` is it
  // taking over. The cache and unregister spies prove nothing is deleted and the worker stays (push notices, ADR-050).
  const phone = ({ onLine = true, next = undefined as 'installing' | 'waiting' | undefined, update = async () => undefined } = {}) => {
    const listeners: Array<() => void> = [];
    const reg = {
      installing: null as object | null,
      waiting: null as object | null,
      unregister: vi.fn(async () => true),
      update: vi.fn(async () => {
        await update();
        if (next) reg[next] = {};
      }),
    };
    const del = vi.fn(async () => true);
    vi.stubGlobal('navigator', {
      onLine,
      serviceWorker: {
        getRegistrations: async () => [reg],
        addEventListener: (type: string, fn: () => void) => type === 'controllerchange' && listeners.push(fn),
      },
    });
    vi.stubGlobal('caches', { keys: async () => ['workbox-precache-v2-https://shop.example/'], delete: del });
    return { reg, del, takeOver: () => listeners.splice(0).forEach((fn) => fn()), listening: () => listeners.length };
  };

  it('offline, reloads nothing and says it will update when back online', async () => {
    const { reg, del } = phone({ onLine: false });
    const reload = vi.fn();
    expect(await loadFreshApp(reload)).toBe('offline');
    expect(reload).not.toHaveBeenCalled();
    expect(reg.update).not.toHaveBeenCalled();
    expect(del).not.toHaveBeenCalled();
    expect(OFFLINE_MESSAGE).toBe('You are offline. The app will update when you are back online.');
  });

  it('reloads at once when no new worker is found', async () => {
    const { reg } = phone();
    const reload = vi.fn();
    expect(await loadFreshApp(reload)).toBe('reloaded');
    expect(reg.update).toHaveBeenCalled();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it.each(['installing', 'waiting'] as const)('with a new worker %s, reloads only after it takes over', async (next) => {
    const { reg, del, takeOver, listening } = phone({ next });
    const reload = vi.fn();
    const done = loadFreshApp(reload, 60_000);
    await vi.waitFor(() => expect(listening()).toBe(1));
    expect(reload).not.toHaveBeenCalled();
    takeOver();
    await done;
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reg.unregister).not.toHaveBeenCalled();
    expect(del).not.toHaveBeenCalled();
  });

  it('reloads anyway after the time limit when the update is slow or the worker never takes over', async () => {
    const slow = phone({ update: () => new Promise<undefined>(() => undefined) });
    const reload = vi.fn();
    await loadFreshApp(reload, 20);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(slow.reg.unregister).not.toHaveBeenCalled();
    expect(slow.del).not.toHaveBeenCalled();

    phone({ next: 'installing' });
    const stuck = vi.fn();
    await loadFreshApp(stuck, 20);
    expect(stuck).toHaveBeenCalledTimes(1);
  });

  it('stops waiting and reloads when the new worker fails to install', async () => {
    const { reg } = phone();
    let change: (() => void) | undefined;
    const worker = { state: 'installing', addEventListener: (_: string, fn: () => void) => (change = fn) };
    reg.update = vi.fn(async () => {
      reg.installing = worker;
    });
    const reload = vi.fn();
    const done = loadFreshApp(reload, 60_000);
    await vi.waitFor(() => expect(change).toBeDefined());
    expect(reload).not.toHaveBeenCalled();
    worker.state = 'redundant';
    change?.();
    await done;
    expect(reload).toHaveBeenCalledTimes(1);
  });

  // #1578: a new worker left waiting was never asked to take over, so the button reloaded into the old app and the server refused it again.
  const worker = (state: string) => {
    const changes: Array<() => void> = [];
    const w = {
      state,
      postMessage: vi.fn(),
      addEventListener: (_: string, fn: () => void) => void changes.push(fn),
      become: (next: string) => {
        w.state = next;
        changes.forEach((fn) => fn());
      },
    };
    return w;
  };

  it('the button asks a waiting worker to take over at once and reloads when it has (#1578)', async () => {
    const { reg, takeOver, listening } = phone();
    const waiting = worker('installed');
    reg.update = vi.fn(async () => void (reg.waiting = waiting));
    const reload = vi.fn();
    const done = loadFreshApp(reload, 60_000, false, true);
    await vi.waitFor(() => expect(listening()).toBe(1));
    expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'BMS_TAKE_OVER' });
    expect(reload).not.toHaveBeenCalled();
    takeOver();
    expect(await done).toBe('reloaded');
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reg.unregister).not.toHaveBeenCalled();
  });

  it('asks an installing worker to take over only once it is installed (#1578)', async () => {
    const { reg, takeOver, listening } = phone();
    const installing = worker('installing');
    reg.update = vi.fn(async () => void (reg.installing = installing));
    const reload = vi.fn();
    const done = loadFreshApp(reload, 60_000, false, true);
    await vi.waitFor(() => expect(listening()).toBe(1));
    expect(installing.postMessage).not.toHaveBeenCalled();
    installing.become('installed');
    expect(installing.postMessage).toHaveBeenCalledWith({ type: 'BMS_TAKE_OVER' });
    takeOver();
    await done;
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('a worker that fails to install never reloads the too-old screen into the old app, which would start over by itself (#1594)', async () => {
    const { reg } = phone();
    const installing = worker('installing');
    reg.update = vi.fn(async () => void (reg.installing = installing));
    const reload = vi.fn();
    const done = loadFreshApp(reload, 60_000, false, true);
    await vi.waitFor(() => expect(reg.update).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    installing.become('redundant');
    expect(await done).toBe('waiting');
    expect(reload).not.toHaveBeenCalled();
  });

  it.each([
    ['the next one takes over', true, 'reloaded', 1],
    ['the next one fails too', false, 'waiting', 0],
  ])('on the too-old screen a saving that fails is asked for once more by itself, and %s (#1687)', async (_, works, end, reloads) => {
    vi.useFakeTimers();
    const { reg, takeOver } = phone();
    const [first, next] = [worker('installing'), worker('installing')];
    const found = [first, next];
    reg.update = vi.fn(async () => void (reg.installing = found.shift() ?? null));
    const reload = vi.fn();
    const done = loadFreshApp(reload, 60_000, false, true);
    await vi.advanceTimersByTimeAsync(1_000);
    first.become('redundant');
    await vi.advanceTimersByTimeAsync(0);
    // Not at once: many phones come back together.
    expect(reg.update).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(reg.update).toHaveBeenCalledTimes(2);
    if (works) takeOver();
    else next.become('redundant');
    expect(await done).toBe(end);
    expect(reload).toHaveBeenCalledTimes(reloads);
    expect(reg.update).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it('the internet goes and comes back between two looks, 20 ms in all: the saving that lost files is asked for again (#1687)', async () => {
    vi.useFakeTimers();
    const { reg, takeOver } = phone();
    const [first, next] = [worker('installing'), worker('installing')];
    const found = [first, next];
    reg.update = vi.fn(async () => void (reg.installing = found.shift() ?? null));
    const reload = vi.fn();
    const done = loadFreshApp(reload, 60_000, false, true);
    // The looks come each second from the start.
    await vi.advanceTimersByTimeAsync(4_500);
    Object.assign(navigator, { onLine: false });
    await vi.advanceTimersByTimeAsync(20);
    Object.assign(navigator, { onLine: true });
    await vi.advanceTimersByTimeAsync(100);
    first.become('redundant');
    await vi.advanceTimersByTimeAsync(3_000);
    expect(reg.update).toHaveBeenCalledTimes(2);
    takeOver();
    expect(await done).toBe('reloaded');
    expect(reload).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  // A file of sw.js lost on the way: the browser throws the new worker away before there is one to look at, and the ask itself fails.
  it.each(['the internet went for a moment', 'nobody noticed why'])('the ask for the new version fails, %s: the too-old screen asks again by itself, no reload into the old app (#1687)', async (why) => {
    vi.useFakeTimers();
    const { reg, takeOver } = phone();
    const next = worker('installing');
    reg.update = vi.fn(async () => {
      if (reg.update.mock.calls.length > 1) return void (reg.installing = next);
      if (why !== 'nobody noticed why') window.dispatchEvent(new Event('offline'));
      throw new TypeError('ServiceWorker script evaluation failed');
    });
    vi.stubGlobal('window', new EventTarget());
    const reload = vi.fn();
    const done = loadFreshApp(reload, 60_000, false, true);
    await vi.advanceTimersByTimeAsync(400);
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(reg.update).toHaveBeenCalledTimes(2);
    takeOver();
    expect(await done).toBe('reloaded');
    expect(reload).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('another saving, not begun here, takes over in the pause after the failed one: the page goes on, and asks for no more (#1687)', async () => {
    vi.useFakeTimers();
    const { reg } = phone();
    const first = worker('installing');
    reg.update = vi.fn(async () => void (reg.installing = first));
    const reload = vi.fn();
    const done = loadFreshApp(reload, 60_000, false, true);
    await vi.advanceTimersByTimeAsync(1_000);
    reg.installing = null;
    first.become('redundant');
    await vi.advanceTimersByTimeAsync(17);
    Object.assign(navigator.serviceWorker, { controller: worker('activated') });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await done).toBe('reloaded');
    expect(reg.update).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it.each([
    ['the third go works', 2, 'reloaded', 3],
    ['it fails every time: three goes more, then the button', 9, 'waiting', 4],
  ])('again after each saving during which the internet was away, and %s (#1687)', async (_, failing, end, asks) => {
    vi.useFakeTimers();
    vi.stubGlobal('window', new EventTarget());
    const { reg, takeOver } = phone();
    let now = worker('installing');
    reg.update = vi.fn(async () => void (reg.installing = now = worker('installing')));
    const reload = vi.fn();
    const done = loadFreshApp(reload, 60_000, false, true);
    for (let i = 0; i < Math.min(failing, 6); i++) {
      await vi.advanceTimersByTimeAsync(5_000);
      window.dispatchEvent(new Event('offline'));
      now.become('redundant');
    }
    await vi.advanceTimersByTimeAsync(5_000);
    takeOver();
    expect(await done).toBe(end);
    expect(reg.update).toHaveBeenCalledTimes(asks);
    expect(reload).toHaveBeenCalledTimes(end === 'reloaded' ? 1 : 0);
    vi.useRealTimers();
  });

  it('on the too-old screen, a worker still waiting past the limit gets no reload into the old app, and is asked again meanwhile (#1578)', async () => {
    vi.useFakeTimers();
    const { reg } = phone();
    const waiting = worker('installed');
    reg.update = vi.fn(async () => void (reg.waiting = waiting));
    const reload = vi.fn();
    const done = loadFreshApp(reload, 3_000, false, true);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await done).toBe('waiting');
    expect(reload).not.toHaveBeenCalled();
    expect(waiting.postMessage.mock.calls.length).toBeGreaterThan(1);
    const asked = waiting.postMessage.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(waiting.postMessage.mock.calls.length).toBeLessThanOrEqual(asked + 1);
    expect(reg.unregister).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  // Issue #1594: "Keep the app open, it goes on from here" and "The update goes on when the internet is back" have to be true.
  it('while the update screen sees files arrive, the limit starts over; once none came for a whole limit it ends as before', async () => {
    vi.useFakeTimers();
    let saved = 0;
    const counted = vi.spyOn(updateProgress, 'savedSoFar').mockImplementation(() => saved);
    phone({ next: 'installing' });
    const reload = vi.fn();
    const done = loadFreshApp(reload);
    for (let round = 0; round < 3; round++) {
      await vi.advanceTimersByTimeAsync(30_000);
      saved += 1;
      await vi.advanceTimersByTimeAsync(15_000);
    }
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(45_000);
    await done;
    expect(reload).toHaveBeenCalledTimes(1);
    counted.mockRestore();
    vi.useRealTimers();
  });

  it.each([[true, 'waiting', 0], [false, 'reloaded', 1]] as const)('a worker still saving on a very slow link is waited for, three minutes with no new file and no longer (too old: %s)', async (stayIfOld, end, reloads) => {
    vi.useFakeTimers();
    const { reg } = phone();
    const installing = worker('installing');
    reg.update = vi.fn(async () => void (reg.installing = installing));
    const reload = vi.fn();
    let ended = '';
    void loadFreshApp(reload, undefined, false, stayIfOld).then((r) => (ended = r));
    await vi.advanceTimersByTimeAsync(170_000);
    expect(ended).toBe('');
    await vi.advanceTimersByTimeAsync(15_000);
    expect(ended).toBe(end);
    expect(reload).toHaveBeenCalledTimes(reloads);
    vi.useRealTimers();
  });

  it('a file every minute from a worker that never ends: the wait is over after nine minutes; one installed late still takes over', async () => {
    vi.useFakeTimers();
    let saved = 0;
    const counted = vi.spyOn(updateProgress, 'savedSoFar').mockImplementation(() => saved);
    const { reg, takeOver } = phone();
    const installing = worker('installing');
    reg.update = vi.fn(async () => void (reg.installing = installing));
    const reload = vi.fn();
    let ended = '';
    void loadFreshApp(reload, undefined, false, true).then((r) => (ended = r));
    for (let minute = 1; minute <= 8; minute++) {
      await vi.advanceTimersByTimeAsync(60_000);
      saved += 1;
    }
    expect(ended).toBe('');
    await vi.advanceTimersByTimeAsync(61_000);
    expect(ended).toBe('waiting');

    ended = '';
    const late = worker('installing');
    reg.update = vi.fn(async () => void (reg.installing = late));
    void loadFreshApp(reload, undefined, false, true).then((r) => (ended = r));
    await vi.advanceTimersByTimeAsync(89_000);
    late.become('installed');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(ended).toBe('');
    takeOver();
    await vi.advanceTimersByTimeAsync(0);
    expect(ended).toBe('reloaded');
    counted.mockRestore();
    vi.useRealTimers();
  });

  it('the network gone before the new worker is in charge: nothing reloads; gone after it took over: the page opens from the phone', async () => {
    const { reg } = phone();
    const installing = worker('installing');
    reg.update = vi.fn(async () => void (reg.installing = installing));
    const reload = vi.fn();
    const cut = loadFreshApp(reload, 60_000);
    await vi.waitFor(() => expect(reg.update).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    Object.assign(navigator, { onLine: false });
    installing.become('redundant');
    expect(await cut).toBe('offline');
    expect(reload).not.toHaveBeenCalled();

    const { takeOver, listening } = phone({ next: 'installing' });
    const over = loadFreshApp(reload, 60_000);
    await vi.waitFor(() => expect(listening()).toBe(1));
    Object.assign(navigator, { onLine: false });
    takeOver();
    expect(await over).toBe('reloaded');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('waits far longer than 3 s by default, for a phone saving a whole new app', async () => {
    vi.useFakeTimers();
    const { takeOver, listening } = phone({ next: 'installing' });
    const reload = vi.fn();
    const done = loadFreshApp(reload);
    await vi.waitFor(() => expect(listening()).toBe(1));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reload).not.toHaveBeenCalled();
    takeOver();
    await done;
    expect(reload).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('still reloads when the browser refuses', async () => {
    vi.stubGlobal('navigator', { serviceWorker: { getRegistrations: async () => { throw new Error('denied'); } } });
    const reload = vi.fn();
    await loadFreshApp(reload);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('reloads where there is no service worker at all', async () => {
    vi.stubGlobal('navigator', {});
    const reload = vi.fn();
    await loadFreshApp(reload);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe('a screen file that never arrives (issue #1053)', () => {
  afterEach(() => vi.useRealTimers());

  it('rejects plainly after its deadline, never as a stale app, and passes a file that arrives in time', async () => {
    vi.useFakeTimers();
    const { fileWithin, ScreenFileMissing, NOT_SAVED_WORDS, SCREEN_FILE_MS } = await import('./stale-app');
    const caught = fileWithin(new Promise<never>(() => {})).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(SCREEN_FILE_MS);
    const error = await caught;
    expect(error).toBeInstanceOf(ScreenFileMissing);
    expect((error as Error).message).toBe(NOT_SAVED_WORDS);
    expect(isStaleAppError(error)).toBe(false);
    await expect(fileWithin(Promise.resolve('screen'))).resolves.toBe('screen');
  });

  it('gives the router a stand-in screen once a route file is late and the server does not answer, so its retries never restart the wait', async () => {
    vi.useFakeTimers();
    const { screenFile, ScreenNotSaved, SCREEN_FILE_MS } = await import('./stale-app');
    const late = screenFile(() => new Promise<{ Route: unknown }>(() => {}), SCREEN_FILE_MS, async () => false);
    await vi.advanceTimersByTimeAsync(SCREEN_FILE_MS);
    const module = (await late) as unknown as Record<string, { options: { component: unknown } }>;
    expect(module.Route?.options.component).toBe(ScreenNotSaved);
    expect(module.CreditRoute?.options.component).toBe(ScreenNotSaved);
    // A fault of the screen itself is no missing file: it is told at once.
    await expect(screenFile(() => Promise.reject(new Error('a fault of its own')))).rejects.toThrow('a fault of its own');
  });

  it('waits on while the server still answers: a big screen on a slow link is slow, not missing (review of #1054)', async () => {
    vi.useFakeTimers();
    const { screenFile, SCREEN_FILE_MS } = await import('./stale-app');
    let arrive: (m: { Route: string }) => void = () => {};
    const slow = screenFile(() => new Promise<{ Route: string }>((done) => (arrive = done)), SCREEN_FILE_MS, async () => true);
    await vi.advanceTimersByTimeAsync(SCREEN_FILE_MS * 3);
    arrive({ Route: 'the real screen' });
    await expect(slow).resolves.toEqual({ Route: 'the real screen' });
  });
});

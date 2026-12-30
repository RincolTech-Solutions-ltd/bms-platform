import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { classify } from '../offline/outbox';
import { memoryStore } from '../offline/store';
import { ARRIVE_MS, clientBuildHeader, createUpdater, IDLE_MS, type UpdaterDeps } from './auto-update';
import { claimReload, reloadClaimState } from './stale-app';
import { setUnsavedWork } from './unsaved-work';

// #576 and #1031, ADR-088 (amended): a phone on an old app updates by itself, but never under the person's hands. It finds out
// from the server's build, shows a quiet notice the moment it is ready, and applies only at one of three safe moments: the
// tab hidden or shown again (a visibilitychange, either way), 3 minutes with no touch, key or scroll (and nothing unsaved,
// typed or on its way to the server), or the notice's own Update now button, every one of them run through the one `trySoon`
// and gated by the same `safe` check. It is never applied at a move between screens any more: that used to reload mid-tap and
// is why #1031 was raised. It still keeps #543's one reload a minute, no reload offline, and leaves the offline sales outbox
// alone. Builds and times are invented.

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) } as unknown as Storage;
};

/** The browser has answered the last question for a new version; a reload waits for that (#1519). */
const answered = () => new Promise<void>((done) => setTimeout(done));

/** The app with somebody already using it, or `opened` just now with nothing touched yet (#1519). */
function setUp(patch: Partial<UpdaterDeps> = {}, storage: Storage | null = memory(), opened = false) {
  let clock = 1_000_000;
  const reloads: undefined[] = [];
  const update = vi.fn(async () => undefined);
  const state = { online: true, typing: false };
  const hidden: number[] = [];
  const notified: number[] = [];
  // The idle clock: only the latest arming counts, the way a real clearTimeout-then-setTimeout would; armed counts how often.
  let idle: { fn: () => void; ms: number } | undefined;
  let armed = 0;
  const updater = createUpdater({
    build: 'sha-old0001',
    update,
    reload: () => void reloads.push(undefined),
    claim: () => claimReload(clock, storage),
    claimState: () => reloadClaimState(clock, storage),
    online: () => state.online,
    typing: () => state.typing,
    announce: (then) => then(),
    hide: () => void hidden.push(clock),
    now: () => clock,
    notify: () => void notified.push(clock),
    armIdleTimer: (fn, ms) => void ((idle = { fn, ms }), armed++),
    ...patch,
  });
  if (!opened) updater.activity();
  armed = 0;
  return {
    updater,
    update,
    reloads,
    state,
    hidden,
    notified,
    tick: (ms: number) => void (clock += ms),
    fireIdle: () => idle?.fn(),
    idleMs: () => idle?.ms,
    armedCount: () => armed,
  };
}

afterEach(() => {
  setUnsavedWork('cart', false);
  setUnsavedWork('form', false);
});

describe('finding out about a new build', () => {
  it('asks for the new worker when an answer names another build', () => {
    const { updater, update } = setUp();
    updater.serverBuild('sha-new0002');
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('asks nothing when the builds match, the server has none, or this app has none (development)', () => {
    const { updater, update } = setUp();
    updater.serverBuild('sha-old0001');
    updater.serverBuild(null);
    updater.serverBuild('unknown');
    expect(update).not.toHaveBeenCalled();
    const dev = setUp({ build: '' });
    dev.updater.serverBuild('sha-new0002');
    expect(dev.update).not.toHaveBeenCalled();
  });

  it('asks once a minute at most, however many answers say so, and never offline', () => {
    const { updater, update, state, tick } = setUp();
    updater.serverBuild('sha-new0002');
    updater.serverBuild('sha-new0002');
    updater.check();
    expect(update).toHaveBeenCalledTimes(1);
    tick(60_000);
    updater.check();
    expect(update).toHaveBeenCalledTimes(2);
    tick(60_000);
    state.online = false;
    updater.check();
    expect(update).toHaveBeenCalledTimes(2);
  });

  it('sends its own build with its commit time, and nothing in development', () => {
    expect(clientBuildHeader('sha-old0001', '20261025120000')).toBe('sha-old0001; built=20261025120000');
    expect(clientBuildHeader('sha-old0001', '')).toBe('sha-old0001');
    expect(clientBuildHeader('', '20261025120000')).toBeNull();
  });
});

describe('the notice, once a new worker takes over (#1031)', () => {
  it('shows the notice and arms the 3-minute idle clock, but reloads nothing yet', () => {
    const { updater, notified, idleMs, reloads } = setUp();
    updater.workerChanged();
    expect(notified).toHaveLength(1);
    expect(idleMs()).toBe(IDLE_MS);
    expect(reloads).toEqual([]);
  });

  it('never shows the notice twice, nor rearms the clock, for a second workerChanged', () => {
    const { updater, notified } = setUp();
    updater.workerChanged();
    updater.workerChanged();
    expect(notified).toHaveLength(1);
  });

  it('a touch, a key or a scroll restarts the idle clock while it waits', () => {
    const { updater, idleMs, armedCount } = setUp();
    updater.workerChanged();
    expect(armedCount()).toBe(1);
    updater.activity();
    updater.activity();
    expect(armedCount()).toBe(3);
    expect(idleMs()).toBe(IDLE_MS);
  });

  it('activity before a new worker is ready arms no clock', () => {
    const { updater, idleMs } = setUp();
    updater.activity();
    expect(idleMs()).toBeUndefined();
  });
});

describe('the three safe moments apply it, never a screen change', () => {
  it('the idle clock, once it fires with nothing unsaved, typed or on its way, applies it', () => {
    const { updater, reloads, fireIdle } = setUp();
    updater.workerChanged();
    fireIdle();
    expect(reloads).toEqual([undefined]);
  });

  it('a visibilitychange, either way, is wired to the same trySoon, so it applies too', () => {
    // The browser wiring (startAutoUpdate) calls trySoon on hidden and on visible again alike; at this level that is trySoon.
    const { updater, reloads } = setUp();
    updater.workerChanged();
    updater.trySoon();
    expect(reloads).toEqual([undefined]);
  });

  it('Update now (the notice button) is the same trySoon, so it applies too, when safe', () => {
    const { updater, reloads } = setUp();
    updater.workerChanged();
    updater.trySoon();
    expect(reloads).toEqual([undefined]);
  });

  it('offers no way to apply it from a move between screens any more', () => {
    const { updater } = setUp();
    expect((updater as unknown as Record<string, unknown>).beforeNavigate).toBeUndefined();
  });

  it('never subscribes to the router: a screen change can never become a reload', () => {
    const source = readFileSync(fileURLToPath(new URL('./auto-update.tsx', import.meta.url)), 'utf8');
    expect(source).not.toMatch(/onBeforeNavigate/);
    expect(readFileSync(fileURLToPath(new URL('../main.tsx', import.meta.url)), 'utf8')).toMatch(/startAutoUpdate\(refreshing\)/);
  });

  it.each([
    ['a cart is open on Sell', (set: boolean) => setUnsavedWork('cart', set)],
    ['a form has typed changes', (set: boolean) => setUnsavedWork('form', set)],
  ])('every safe moment waits while %s, and applies once it clears', (_what, setDirty) => {
    const { updater, reloads, fireIdle } = setUp();
    updater.workerChanged();
    setDirty(true);
    fireIdle();
    expect(reloads).toEqual([]);
    updater.trySoon();
    expect(reloads).toEqual([]);
    setDirty(false);
    fireIdle();
    expect(reloads).toEqual([undefined]);
  });

  it('every safe moment waits while someone types, and applies once typing stops', () => {
    const { updater, reloads, state, fireIdle } = setUp();
    updater.workerChanged();
    state.typing = true;
    fireIdle();
    updater.trySoon();
    expect(reloads).toEqual([]);
    state.typing = false;
    updater.trySoon();
    expect(reloads).toEqual([undefined]);
  });

  it('every safe moment waits while a save is on its way, and applies once it ends', () => {
    const { updater, reloads, fireIdle } = setUp();
    updater.workerChanged();
    updater.writeStarted();
    fireIdle();
    updater.trySoon();
    expect(reloads).toEqual([]);
    updater.writeEnded();
    updater.trySoon();
    expect(reloads).toEqual([undefined]);
  });

  it('no write ending, however it ends, ever applies the update by itself: that would be a fourth, unlisted safe moment (review of #1031)', () => {
    const { updater, reloads } = setUp();
    updater.workerChanged();
    updater.writeStarted();
    // writeEnded alone, with no safe moment of its own in between (not even the forced end of a write the api client gave
    // up waiting for, review of #579), must never reload: only the next idle, visibility or Update now tap does.
    updater.writeEnded();
    expect(reloads).toEqual([]);
  });

  it('a write that never answered only unblocks the next safe moment; it does not become one itself', () => {
    const { updater, reloads, fireIdle } = setUp();
    updater.workerChanged();
    updater.writeStarted();
    updater.writeEnded();
    expect(reloads).toEqual([]);
    // The idle clock, armed independently by workerChanged, still fires on its own and now finds nothing in the way.
    fireIdle();
    expect(reloads).toEqual([undefined]);
  });

  it('shows the toast before it reloads', () => {
    const order: string[] = [];
    const { updater } = setUp({ announce: (then) => (order.push('toast'), then()), reload: () => void order.push('reload') });
    updater.workerChanged();
    updater.trySoon();
    expect(order).toEqual(['toast', 'reload']);
  });
});

describe('the moment the toast shows (review of #579, still true after #1031)', () => {
  /** An announce that holds the reload until `fire` is called, as the 1.2 s toast does. */
  const held = () => {
    const pending: (() => void)[] = [];
    return { announce: (then: () => void) => void pending.push(then), fire: () => pending.splice(0).forEach((f) => f()) };
  };

  it('checks again when the toast is over: a save tapped meanwhile calls the reload off, and the next safe moment picks it up again', () => {
    const toast = held();
    const { updater, reloads, hidden } = setUp({ announce: toast.announce });
    updater.workerChanged();
    updater.trySoon();
    updater.writeStarted();
    toast.fire();
    expect(reloads).toEqual([]);
    expect(hidden).toHaveLength(1);
    updater.writeEnded();
    updater.trySoon();
    toast.fire();
    expect(reloads).toEqual([undefined]);
  });

  it('a cart started while the toast shows calls the reload off too', () => {
    const toast = held();
    const { updater, reloads } = setUp({ announce: toast.announce });
    updater.workerChanged();
    updater.trySoon();
    setUnsavedWork('cart', true);
    toast.fire();
    expect(reloads).toEqual([]);
  });

  it('typing starting while the toast shows (hidden or not) calls the reload off too, never losing a keystroke to the hide moment (review of #1031)', () => {
    const toast = held();
    const { updater, reloads, state } = setUp({ announce: toast.announce });
    updater.workerChanged();
    updater.trySoon();
    state.typing = true;
    toast.fire();
    expect(reloads).toEqual([]);
  });

  it('claims the one reload of the minute only when it really reloads', () => {
    const storage = memory();
    const toast = held();
    const { updater, reloads } = setUp({ announce: toast.announce }, storage);
    updater.workerChanged();
    updater.trySoon();
    setUnsavedWork('form', true);
    toast.fire();
    setUnsavedWork('form', false);
    updater.trySoon();
    toast.fire();
    expect(reloads).toEqual([undefined]);
  });

  it('a reload held back by the one-a-minute rule never retries itself blindly once the minute is up; only the next genuine safe moment does (review of #1031)', () => {
    const storage = memory();
    claimReload(1_000_000 - 10_000, storage);
    const { updater, reloads, tick } = setUp({}, storage);
    updater.workerChanged();
    updater.trySoon();
    expect(reloads).toEqual([]);
    // There is no hidden 60-second timer any more (review of #1031): that was a fourth, unlisted safe moment, applying
    // the instant the minute happened to be up, whatever the person was doing right then. Time passing alone does nothing.
    tick(60_000);
    expect(reloads).toEqual([]);
    // Only the next real safe moment (here, another trySoon) does, and by then the minute really is over.
    updater.trySoon();
    expect(reloads).toEqual([undefined]);
  });

  it('never flashes the toast while the minute is not over, however many safe moments try (a clock set back)', () => {
    const storage = memory();
    // The last reload is in the future for this clock, as after the phone set its clock back: the minute does not end.
    claimReload(1_000_000 + 3_600_000, storage);
    let toasts = 0;
    const { updater, reloads } = setUp({ announce: (then) => (toasts++, then()) }, storage);
    updater.workerChanged();
    for (let i = 0; i < 5; i++) updater.trySoon();
    expect(toasts).toBe(0);
    expect(reloads).toEqual([]);
  });

  it('once the clock is right again, the next safe moment applies it: one toast for the one real attempt', () => {
    const storage = memory();
    claimReload(1_000_000 + 3_600_000, storage);
    let toasts = 0;
    const { updater, reloads, tick } = setUp({ announce: (then) => (toasts++, then()) }, storage);
    updater.workerChanged();
    updater.trySoon();
    expect(toasts).toBe(0);
    // The clock is right again and the minute is long over; the tab comes back into view.
    tick(3_700_000);
    updater.trySoon();
    expect(toasts).toBe(1);
    expect(reloads).toEqual([undefined]);
  });

  it('when the reloads cannot be counted: no toast, however long it runs', () => {
    let toasts = 0;
    const { updater, reloads, tick } = setUp({ announce: (then) => (toasts++, then()) }, null);
    updater.workerChanged();
    for (let i = 0; i < 3; i++) {
      tick(120_000);
      updater.trySoon();
    }
    expect(toasts).toBe(0);
    expect(reloads).toEqual([]);
  });

  it.each([
    ['forgets the claim', { getItem: () => null, setItem: () => undefined }],
    [
      'is full and refuses the claim',
      {
        getItem: () => null,
        setItem: () => {
          throw new DOMException('full', 'QuotaExceededError');
        },
      },
    ],
  ])('a storage that %s shows the toast once and never again, whatever wakes the update', (_, storage) => {
    let toasts = 0;
    const { updater, reloads, hidden, tick } = setUp({ announce: (then) => (toasts++, then()) }, storage as unknown as Storage);
    updater.workerChanged();
    for (let i = 0; i < 3; i++) {
      tick(120_000);
      updater.trySoon();
      updater.writeStarted();
      updater.writeEnded();
      setUnsavedWork('form', true);
      setUnsavedWork('form', false);
      updater.check();
    }
    expect(toasts).toBe(1);
    expect(hidden).toHaveLength(1);
    expect(reloads).toEqual([]);
  });
});

describe('no reload loop (#543)', () => {
  it('reloads once a minute at most', () => {
    const storage = memory();
    const reloads: unknown[] = [];
    const deps = { reload: () => void reloads.push(1) };
    const first = setUp(deps, storage);
    first.updater.workerChanged();
    first.updater.trySoon();
    const second = setUp(deps, storage);
    second.updater.workerChanged();
    second.updater.trySoon();
    expect(reloads).toHaveLength(1);
  });

  it('never reloads offline, and does once back online', () => {
    const { updater, reloads, state } = setUp();
    state.online = false;
    updater.workerChanged();
    updater.trySoon();
    expect(reloads).toEqual([]);
    state.online = true;
    updater.trySoon();
    expect(reloads).toEqual([undefined]);
  });

  it('never reloads when the reloads cannot be counted', () => {
    const { updater, reloads } = setUp({}, null);
    updater.workerChanged();
    updater.trySoon();
    expect(reloads).toEqual([]);
  });
});

describe('the offline sales outbox', () => {
  it('survives the update: an update reloads and deletes no stored data', async () => {
    const store = memoryStore();
    await store.addItem({
      id: 'sale-1', scope: 'test.example|u1', key: 'key-1', request: { payment_method: 'cash', lines: [] }, occurredAt: '2026-10-25T08:00:00Z',
      branchId: 'b1', branchName: 'Test Branch A', method: 'cash', totalMinor: 1000, lines: [], provisionalNo: 'P-1', state: 'queued', attempts: 0, nextAttemptAt: 0,
    });
    const deleteDatabase = vi.fn();
    const deleteCache = vi.fn();
    vi.stubGlobal('indexedDB', { deleteDatabase });
    vi.stubGlobal('caches', { delete: deleteCache, keys: async () => ['workbox-precache'] });
    const { updater, reloads } = setUp();
    updater.serverBuild('sha-new0002');
    await answered();
    updater.workerChanged();
    updater.trySoon();
    expect(reloads).toHaveLength(1);
    expect(deleteDatabase).not.toHaveBeenCalled();
    expect(deleteCache).not.toHaveBeenCalled();
    expect((await store.outbox('test.example|u1')).map((i) => i.id)).toEqual(['sale-1']);
    vi.unstubAllGlobals();
  });

  it('keeps a sale the server refused as too old waiting, without counting it towards giving up', () => {
    expect(classify(426, { code: 'app_too_old', detail: 'A new version of the app is ready.' })).toEqual({
      kind: 'retry',
      message: 'A new version of the app is ready.',
      answered: false,
      unanswered: false,
    });
  });
});

describe('the plugin leaves the reload to the app', () => {
  it('vite-plugin-pwa (autoUpdate) calls onNeedReload instead of reloading when a new worker activates', () => {
    // main.tsx passes onNeedReload; if a plugin upgrade dropped this branch, the immediate mid-sale reload would be back.
    const register = readFileSync(fileURLToPath(new URL('../../node_modules/vite-plugin-pwa/dist/client/build/register.js', import.meta.url)), 'utf8');
    expect(register).toMatch(/addEventListener\("activated"[\s\S]*?if \(onNeedReload\)\s*onNeedReload\(\);\s*else\s*window\.location\.reload\(\)/);
    expect(readFileSync(fileURLToPath(new URL('../main.tsx', import.meta.url)), 'utf8')).toMatch(/onNeedReload: \(\) => void workerTookOver\(\)/);
  });
});

describe('opening the app and coming back to it stay a safe moment until the first touch (#1519)', () => {
  const opened = (patch: Partial<UpdaterDeps> = {}) => setUp(patch, memory(), true);

  it('a version that arrives after the opening applies at once, with no notice', () => {
    const { updater, reloads, notified, tick } = opened();
    tick(ARRIVE_MS);
    updater.workerChanged();
    expect(reloads).toHaveLength(1);
    expect(notified).toEqual([]);
  });

  it('later than that somebody may be reading: the notice, and three quiet minutes from there', () => {
    const { updater, reloads, notified, tick, idleMs } = opened();
    tick(ARRIVE_MS + 1);
    updater.workerChanged();
    expect(reloads).toEqual([]);
    expect(notified).toHaveLength(1);
    expect(idleMs()).toBe(IDLE_MS);
  });

  it('a touch since the opening: the notice only, then the next return applies it with no tap', () => {
    const { updater, reloads, notified, tick } = opened();
    updater.activity();
    updater.workerChanged();
    expect(reloads).toEqual([]);
    expect(notified).toHaveLength(1);
    tick(5_000);
    updater.shownAgain(1_000);
    expect(reloads).toHaveLength(1);
  });

  it('a version that arrives after coming back applies at once; a touch since the return stops it', async () => {
    for (const touched of [false, true]) {
      const { updater, reloads, tick } = setUp();
      tick(600_000);
      updater.shownAgain(600_000);
      await answered();
      if (touched) updater.activity();
      tick(20_000);
      updater.workerChanged();
      expect(reloads).toHaveLength(touched ? 0 : 1);
    }
  });

  it('a page nobody can see takes it at once', () => {
    const { updater, reloads } = setUp({ hidden: () => true });
    updater.workerChanged();
    expect(reloads).toHaveLength(1);
  });

  it.each(['cart', 'form'])('a %s that came back with the opening is never reloaded away', (what) => {
    setUnsavedWork(what, true);
    const { updater, reloads, fireIdle } = opened();
    updater.workerChanged();
    fireIdle();
    expect(reloads).toEqual([]);
  });

  it('a sale being sent at the start holds it, and it follows a second later while nobody touched', () => {
    const { updater, reloads, idleMs, fireIdle } = opened();
    updater.writeStarted();
    updater.workerChanged();
    expect(reloads).toEqual([]);
    expect(idleMs()).toBe(1_000);
    updater.writeEnded();
    expect(reloads).toEqual([]);
    fireIdle();
    expect(reloads).toHaveLength(1);
  });

  it('a touch while that sale is being sent ends the moment', () => {
    const { updater, reloads, idleMs } = opened();
    updater.writeStarted();
    updater.workerChanged();
    updater.activity();
    updater.writeEnded();
    expect(idleMs()).toBe(IDLE_MS);
    expect(reloads).toEqual([]);
  });

  it('a touch while the cover shows calls it off; after Update now it does not', () => {
    let fire = () => {};
    const { updater, reloads, hidden } = opened({ announce: (then) => void (fire = then) });
    updater.workerChanged();
    updater.activity();
    fire();
    expect(reloads).toEqual([]);
    expect(hidden).toHaveLength(1);
    updater.trySoon(true);
    updater.activity();
    fire();
    expect(reloads).toHaveLength(1);
  });

  it('never offline', () => {
    const { updater, reloads, state } = opened();
    state.online = false;
    updater.workerChanged();
    expect(reloads).toEqual([]);
  });

  it('coming back asks for a new version again although a check ran half a minute ago, but not twice in ten seconds', () => {
    const { updater, update, tick } = setUp();
    updater.check();
    tick(30_000);
    updater.shownAgain(5_000);
    expect(update).toHaveBeenCalledTimes(2);
    tick(5_000);
    updater.shownAgain(1_000);
    expect(update).toHaveBeenCalledTimes(2);
  });

  it('a check that failed does not use up the minute', async () => {
    const update = vi.fn(async () => Promise.reject(new TypeError('Load failed')));
    const { updater } = setUp({ update });
    updater.check();
    await new Promise((done) => setTimeout(done, 0));
    updater.serverBuild('sha-new0002');
    expect(update).toHaveBeenCalledTimes(2);
  });

  it('a reload the phone slept through is asked for once more at the return, whatever the minute says, and only once', () => {
    const { updater, reloads, tick } = setUp();
    updater.workerChanged();
    updater.trySoon();
    expect(reloads).toHaveLength(1);
    tick(5_000);
    updater.shownAgain(5_000);
    expect(reloads).toHaveLength(2);
    tick(5_000);
    updater.shownAgain(5_000);
    expect(reloads).toHaveLength(2);
  });

  it('work on the page that no form registered leaves only the notice, at every moment but Update now', async () => {
    const { updater, reloads, fireIdle, notified, tick } = opened({ kept: () => true });
    updater.workerChanged();
    updater.trySoon();
    tick(600_000);
    updater.shownAgain(600_000);
    fireIdle();
    expect(reloads).toEqual([]);
    expect(notified).toHaveLength(1);
    await answered();
    updater.trySoon(true);
    expect(reloads).toHaveLength(1);
  });
});

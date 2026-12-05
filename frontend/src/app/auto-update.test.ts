import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { classify } from '../offline/outbox';
import { memoryStore } from '../offline/store';
import { clientBuildHeader, createUpdater, IDLE_MS, type UpdaterDeps } from './auto-update';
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

function setUp(patch: Partial<UpdaterDeps> = {}, storage: Storage | null = memory()) {
  let clock = 1_000_000;
  const reloads: undefined[] = [];
  const update = vi.fn(async () => undefined);
  const state = { online: true, typing: false };
  const hidden: number[] = [];
  const later: { fn: () => void; ms: number }[] = [];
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
    later: (fn, ms) => void later.push({ fn, ms }),
    now: () => clock,
    notify: () => void notified.push(clock),
    armIdleTimer: (fn, ms) => void ((idle = { fn, ms }), armed++),
    ...patch,
  });
  return {
    updater,
    update,
    reloads,
    state,
    hidden,
    later,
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
    // The browser wiring (startAutoUpdate) calls trySoon(true) on hidden and on visible again alike: typing is ignored
    // there, review of #1031 below.
    const { updater, reloads } = setUp();
    updater.workerChanged();
    updater.trySoon(true);
    expect(reloads).toEqual([undefined]);
  });

  it('Update now (the notice button) is the same trySoon, so it applies too, when safe', () => {
    // The button calls trySoon(true) too (a tap itself shows intent), review of #1031 below.
    const { updater, reloads } = setUp();
    updater.workerChanged();
    updater.trySoon(true);
    expect(reloads).toEqual([undefined]);
  });

  it('a field that only kept the focus does not block hiding the tab or Update now for ever, only the idle moment (review of #1031)', () => {
    const { updater, reloads, state, fireIdle } = setUp();
    updater.workerChanged();
    state.typing = true;
    // The idle moment still waits for it, exactly as the issue's own wording ties "nothing is being typed" to it alone.
    fireIdle();
    expect(reloads).toEqual([]);
    // Hiding the tab (or Update now, the same trySoon(true)) does not: a focused field proves nothing about a hidden tab.
    updater.trySoon(true);
    expect(reloads).toEqual([undefined]);
  });

  it('offers no way to apply it from a move between screens any more', () => {
    const { updater } = setUp();
    expect((updater as unknown as Record<string, unknown>).beforeNavigate).toBeUndefined();
  });

  it('never subscribes to the router: a screen change can never become a reload', () => {
    const source = readFileSync(fileURLToPath(new URL('./auto-update.tsx', import.meta.url)), 'utf8');
    expect(source).not.toMatch(/onBeforeNavigate/);
    expect(readFileSync(fileURLToPath(new URL('../main.tsx', import.meta.url)), 'utf8')).toMatch(/startAutoUpdate\(\)/);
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

  it('the idle moment waits while someone types, and applies once typing stops (review of #1031: this is the one moment typing still gates)', () => {
    const { updater, reloads, state, fireIdle } = setUp();
    updater.workerChanged();
    state.typing = true;
    fireIdle();
    expect(reloads).toEqual([]);
    state.typing = false;
    fireIdle();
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

  it('a reload held back by the one-a-minute rule is tried again after the minute, without waiting for another safe moment', () => {
    const storage = memory();
    claimReload(1_000_000 - 10_000, storage);
    const { updater, reloads, later, tick } = setUp({}, storage);
    updater.workerChanged();
    updater.trySoon();
    expect(reloads).toEqual([]);
    expect(later.map((l) => l.ms)).toEqual([60_000]);
    tick(60_000);
    later.shift()?.fn();
    expect(reloads).toEqual([undefined]);
  });

  /** Runs every retry the updater schedules, as the timers would, until none is left (or a bound is hit). */
  const drain = (later: { fn: () => void }[]) => {
    let runs = 0;
    while (later.length > 0 && runs < 100) {
      later.shift()?.fn();
      runs++;
    }
    return runs;
  };

  it('never flashes the toast while the minute is not over, and stops trying after a few times (a clock set back)', () => {
    const storage = memory();
    // The last reload is in the future for this clock, as after the phone set its clock back: the minute does not end.
    claimReload(1_000_000 + 3_600_000, storage);
    let toasts = 0;
    const { updater, reloads, later } = setUp({ announce: (then) => (toasts++, then()) }, storage);
    updater.workerChanged();
    updater.trySoon();
    expect(drain(later)).toBe(5);
    expect(toasts).toBe(0);
    expect(reloads).toEqual([]);
  });

  it('after the capped retries, the next safe moment tries again: one toast for the one real attempt', () => {
    const storage = memory();
    claimReload(1_000_000 + 3_600_000, storage);
    let toasts = 0;
    const { updater, reloads, later, tick } = setUp({ announce: (then) => (toasts++, then()) }, storage);
    updater.workerChanged();
    updater.trySoon();
    drain(later);
    expect(toasts).toBe(0);
    // The clock is right again and the minute is long over; the tab comes back into view.
    tick(3_700_000);
    updater.trySoon();
    expect(toasts).toBe(1);
    expect(reloads).toEqual([undefined]);
    expect(drain(later)).toBe(0);
  });

  it('when the reloads cannot be counted: no toast, no retry, however long it runs', () => {
    let toasts = 0;
    const { updater, reloads, later } = setUp({ announce: (then) => (toasts++, then()) }, null);
    updater.workerChanged();
    updater.trySoon();
    expect(drain(later)).toBe(0);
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
    const { updater, reloads, later, hidden, tick } = setUp({ announce: (then) => (toasts++, then()) }, storage as unknown as Storage);
    updater.workerChanged();
    expect(drain(later)).toBe(0);
    for (let i = 0; i < 3; i++) {
      tick(120_000);
      updater.trySoon();
      updater.writeStarted();
      updater.writeEnded();
      setUnsavedWork('form', true);
      setUnsavedWork('form', false);
      updater.check();
    }
    expect(drain(later)).toBe(0);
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
    });
  });
});

describe('the plugin leaves the reload to the app', () => {
  it('vite-plugin-pwa (autoUpdate) calls onNeedReload instead of reloading when a new worker activates', () => {
    // main.tsx passes onNeedReload; if a plugin upgrade dropped this branch, the immediate mid-sale reload would be back.
    const register = readFileSync(fileURLToPath(new URL('../../node_modules/vite-plugin-pwa/dist/client/build/register.js', import.meta.url)), 'utf8');
    expect(register).toMatch(/addEventListener\("activated"[\s\S]*?if \(onNeedReload\)\s*onNeedReload\(\);\s*else\s*window\.location\.reload\(\)/);
    expect(readFileSync(fileURLToPath(new URL('../main.tsx', import.meta.url)), 'utf8')).toMatch(/onNeedReload: \(\) => updater\.workerChanged\(\)/);
  });
});

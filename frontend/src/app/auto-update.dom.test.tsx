// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// #576, ADR-088 (amended by #1031): the quiet notice once an update is ready, the toast right before it reloads by itself, the
// full screen when the API answers 426 app_too_old, the plain notice when a screen file could not load with something
// unsaved, and the unsaved-work registry that a money form's draft fills. Builds are invented.

function setOnline(value: boolean) {
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, value });
}

// A test that stubs window.location (to spy on reload) replaces the whole object, which jsdom's internals (document.baseURI,
// which import.meta.url resolution reads through) refuse once it is not a real Location any more. vi.unstubAllGlobals() does
// not undo Object.defineProperty, so this restores the real one after every test instead.
const REAL_LOCATION = Object.getOwnPropertyDescriptor(window, 'location')!;
const REAL_VISIBILITY_STATE = Object.getOwnPropertyDescriptor(document, 'visibilityState');

/** Every updater a test starts ends with it, or it would answer the next test's events. */
const running: (() => void)[] = [];

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('VITE_BMS_BUILD', 'sha-old0001');
  vi.stubEnv('VITE_BMS_BUILT', '20261025120000');
  sessionStorage.clear();
  setOnline(true);
});

afterEach(() => {
  running.splice(0).forEach((end) => end());
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  Object.defineProperty(window, 'location', REAL_LOCATION);
  // review of #1031: a test that redefines document.visibilityState (the hidden/shown test) must not leave it stuck for
  // every test after it, the same leak the location restore above already guards against.
  if (REAL_VISIBILITY_STATE) Object.defineProperty(document, 'visibilityState', REAL_VISIBILITY_STATE);
  else Reflect.deleteProperty(document, 'visibilityState');
});

describe('the app is too old for the server (426 app_too_old)', () => {
  it('sends its build, covers the app with the update screen and loads the new app, keeping the worker', async () => {
    const unregister = vi.fn();
    const update = vi.fn(async () => undefined);
    Object.defineProperty(window.navigator, 'serviceWorker', {
      configurable: true,
      value: { getRegistrations: async () => [{ update, unregister, installing: null, waiting: null }], addEventListener: vi.fn() },
    });
    const sent: Request[] = [];
    // openapi-fetch builds a Request from the path; Node's Request needs a whole address.
    const Base = globalThis.Request;
    vi.stubGlobal('Request', class extends Base {
      constructor(input: RequestInfo | URL, init?: RequestInit) {
        super(typeof input === 'string' && input.startsWith('/') ? `http://localhost${input}` : input, init);
      }
    });
    vi.stubGlobal('fetch', async (request: Request) => {
      sent.push(request);
      return new Response(JSON.stringify({ code: 'app_too_old', detail: 'A new version of the app is ready.' }), {
        status: 426,
        headers: { 'content-type': 'application/problem+json', 'Bms-Build': 'sha-new0002' },
      });
    });
    const { api } = await import('../api/client');
    const { AutoUpdateLayer } = await import('./auto-update');
    render(<AutoUpdateLayer />);
    await act(async () => {
      await api.GET('/api/v1/me');
    });
    expect(sent[0]?.headers.get('Bms-Client-Build')).toBe('sha-old0001; built=20261025120000');
    expect(screen.getByRole('alertdialog', { name: 'Updating the app' })).toBeTruthy();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(update).toHaveBeenCalled();
    expect(unregister).not.toHaveBeenCalled();
    Reflect.deleteProperty(window.navigator, 'serviceWorker');
  });

  it('offline it says so and reloads nothing, then updates once back online', async () => {
    setOnline(false);
    const { AutoUpdateLayer, forceUpdate } = await import('./auto-update');
    const load = vi.fn(async () => 'reloaded' as const);
    render(<AutoUpdateLayer />);
    // The server is asked first (issue #1715), and does not answer here.
    act(() => forceUpdate(load, () => true));
    await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
    expect(screen.getByRole('alertdialog').textContent).toContain('No internet. The update goes on when the internet is back.');
    expect(load).not.toHaveBeenCalled();
    setOnline(true);
    act(() => forceUpdate(load, () => true));
    expect(load).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alertdialog').textContent).not.toContain('No internet');
    expect(screen.getByRole('progressbar')).toBeTruthy();
  });

  it('after a reload within the minute it offers the button instead of reloading again', async () => {
    const { AutoUpdateLayer, forceUpdate } = await import('./auto-update');
    const load = vi.fn(async () => 'reloaded' as const);
    render(<AutoUpdateLayer />);
    act(() => forceUpdate(load, () => false));
    expect(load).not.toHaveBeenCalled();
    expect(screen.getByRole('alertdialog', { name: 'The app could not finish updating' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('a new app still not in charge after the wait offers the button instead of reloading into the old one (#1578)', async () => {
    const { AutoUpdateLayer, forceUpdate } = await import('./auto-update');
    const load = vi.fn(async () => 'waiting' as const);
    render(<AutoUpdateLayer />);
    await act(async () => forceUpdate(load, () => true));
    expect(load).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alertdialog', { name: 'The app could not finish updating' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});

// JUSTIFICATION-A3: #1031 replaces the single "reloads at once" case with three distinct safe moments (idle, visibility, the
// notice's own button) that the issue asks to be tested one by one, plus the persistent notice itself; this is that test group.
describe('the notice that a new version is ready, and the three safe moments (#1031)', () => {
  it('shows the notice once the worker takes over, not the toast, and it stays well past an ordinary toast\'s 4 seconds (rule 32: persistent, not a toast that times out)', async () => {
    vi.useFakeTimers();
    const { AutoUpdateLayer, updater } = await import('./auto-update');
    render(<AutoUpdateLayer />);
    act(() => (updater.activity(), updater.workerChanged()));
    expect(screen.getByText('A new version is ready. It starts when you are not busy.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Update now' })).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(screen.getByText('A new version is ready. It starts when you are not busy.')).toBeTruthy();
  });

  it('the cover "Updating the app" shows right before it reloads, once a safe moment comes (#1519)', async () => {
    vi.useFakeTimers();
    const { AutoUpdateLayer, updater } = await import('./auto-update');
    render(<AutoUpdateLayer />);
    act(() => (updater.activity(), updater.workerChanged()));
    act(() => updater.trySoon());
    const cover = screen.getByRole('status');
    // It moves, and says what the cover of the page that comes says (#1622).
    expect(cover.textContent).toBe('Updating the appOpening the new version');
    expect(cover.className).toContain('update-cover');
    expect(cover.querySelector('.update-bar-unknown')).not.toBeNull();
  });

  it('Update now applies it at once when nothing is unsaved, typed or on its way', async () => {
    vi.useFakeTimers();
    const { AutoUpdateLayer, updater } = await import('./auto-update');
    const reload = vi.fn();
    Object.defineProperty(window, 'location', { value: { ...window.location, reload }, configurable: true });
    render(<AutoUpdateLayer />);
    act(() => (updater.activity(), updater.workerChanged()));
    act(() => screen.getByRole('button', { name: 'Update now' }).click());
    expect(screen.getByRole('status').textContent).toContain('Updating the app');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_200);
    });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('Update now while a money form holds a draft never reloads, and says why instead of reading as broken (review of #1031)', async () => {
    vi.useFakeTimers();
    const { AutoUpdateLayer, NOTICE_WORDS, NOTICE_BUSY_HINT, updater } = await import('./auto-update');
    const { usePersistedDraft } = await import('../areas/staff/retail/idempotency');
    let form: ReturnType<typeof usePersistedDraft<{ lines: string[] }>> | undefined;
    function Cart() {
      form = usePersistedDraft('test-notice-cart', { lines: [] as string[] });
      return null;
    }
    render(
      <>
        <AutoUpdateLayer />
        <Cart />
      </>,
    );
    act(() => form?.setDraft({ lines: ['Test Item 01'] }));
    act(() => (updater.activity(), updater.workerChanged()));
    act(() => screen.getByRole('button', { name: 'Update now' }).click());
    expect(screen.queryByText('Updating the app')).toBeNull();
    expect(screen.queryByText(NOTICE_WORDS)).toBeNull();
    expect(screen.getByText(NOTICE_BUSY_HINT)).toBeTruthy();
    // The hint is only a flash: the usual words come back on their own, and the button still works once safe.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    expect(screen.getByText(NOTICE_WORDS)).toBeTruthy();
    // The same tap goes ahead once the draft is gone: the button was never broken, only waiting (rule 32's own toast,
    // shown the moment the claim is taken, well before the reload itself runs).
    act(() => form?.setDraft({ lines: [] }));
    act(() => screen.getByRole('button', { name: 'Update now' }).click());
    expect(screen.getByText('Updating the app')).toBeTruthy();
  });

  it('Update now says a neutral word, not the sale hint, when nothing is unsaved but a reload already ran (review of #1031)', async () => {
    const { AutoUpdateLayer, NOTICE_BUSY_HINT, NOTICE_LATER_HINT, updater } = await import('./auto-update');
    const { claimReload } = await import('./stale-app');
    claimReload(); // takes the one-reload-a-minute slot, as a reload moments ago would have
    render(<AutoUpdateLayer />);
    act(() => (updater.activity(), updater.workerChanged()));
    act(() => screen.getByRole('button', { name: 'Update now' }).click());
    expect(screen.getByText(NOTICE_LATER_HINT)).toBeTruthy();
    expect(screen.queryByText(NOTICE_BUSY_HINT)).toBeNull();
  });

  it("notify falls back to the notice over a preload-error already up, so a worker taking over is never announced to no one (review of #1031)", async () => {
    const { AutoUpdateLayer, NOTICE_WORDS, PRELOAD_ERROR_WORDS, reportPreloadError, updater } = await import('./auto-update');
    render(<AutoUpdateLayer />);
    act(() => reportPreloadError());
    expect(screen.getByText(PRELOAD_ERROR_WORDS)).toBeTruthy();
    act(() => (updater.activity(), updater.workerChanged()));
    expect(screen.queryByText(PRELOAD_ERROR_WORDS)).toBeNull();
    expect(screen.getByText(NOTICE_WORDS)).toBeTruthy();
  });

  it('the preload-error button says so instead of doing nothing when the claim is already taken (review of #1031)', async () => {
    const { AutoUpdateLayer, PRELOAD_ERROR_WORDS, PRELOAD_RETRY_HINT, reportPreloadError } = await import('./auto-update');
    const { claimReload } = await import('./stale-app');
    claimReload(); // takes the one-reload-a-minute slot, as a reload moments ago would have
    render(<AutoUpdateLayer />);
    act(() => reportPreloadError());
    act(() => screen.getByRole('button', { name: 'Load the page again' }).click());
    expect(screen.queryByText(PRELOAD_ERROR_WORDS)).toBeNull();
    expect(screen.getByText(PRELOAD_RETRY_HINT)).toBeTruthy();
  });

  it('3 minutes with no touch, key or scroll applies it by itself, once startAutoUpdate wires the idle clock', async () => {
    vi.useFakeTimers();
    const mod = await import('./auto-update');
    const reload = vi.fn();
    Object.defineProperty(window, 'location', { value: { ...window.location, reload }, configurable: true });
    render(<mod.AutoUpdateLayer />);
    running.push(mod.startAutoUpdate());
    act(() => (mod.updater.activity(), mod.updater.workerChanged()));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(mod.IDLE_MS + 1_200);
    });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('a touch resets the idle clock: it never fires 3 minutes after the worker took over, only 3 minutes after the last touch', async () => {
    vi.useFakeTimers();
    const mod = await import('./auto-update');
    const reload = vi.fn();
    Object.defineProperty(window, 'location', { value: { ...window.location, reload }, configurable: true });
    render(<mod.AutoUpdateLayer />);
    running.push(mod.startAutoUpdate());
    act(() => (mod.updater.activity(), mod.updater.workerChanged()));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(mod.IDLE_MS - 10_000);
    });
    document.dispatchEvent(new Event('touchstart'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(mod.IDLE_MS - 10_000);
    });
    expect(reload).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000 + 1_200);
    });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('the tab hidden, or shown again, applies it (startAutoUpdate wires both to the same safe check)', async () => {
    vi.useFakeTimers();
    const mod = await import('./auto-update');
    const reload = vi.fn();
    Object.defineProperty(window, 'location', { value: { ...window.location, reload }, configurable: true });
    render(<mod.AutoUpdateLayer />);
    running.push(mod.startAutoUpdate());
    act(() => (mod.updater.activity(), mod.updater.workerChanged()));
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_200);
    });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  // JUSTIFICATION-A3: review of #1031's must-fix 1 (typing wrongly blocked the hidden/shown moment forever) and the
  // later review's must-fix A (fixing that must not lose typed text in an unregistered form); these two DOM tests are
  // the smallest proof of both sides of the same isTyping() change, built on the hidden/shown fixture above.
  it('an empty field that only kept the focus (a barcode scanner left in a search box) does not block hiding the tab', async () => {
    vi.useFakeTimers();
    const mod = await import('./auto-update');
    const reload = vi.fn();
    Object.defineProperty(window, 'location', { value: { ...window.location, reload }, configurable: true });
    render(
      <>
        <mod.AutoUpdateLayer />
        <input type="text" aria-label="Item search" />
      </>,
    );
    act(() => screen.getByLabelText('Item search').focus());
    running.push(mod.startAutoUpdate());
    act(() => (mod.updater.activity(), mod.updater.workerChanged()));
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_200);
    });
    // The field never lost focus (a hidden tab does not blur it), yet the update still applied: there was nothing in it.
    expect(document.activeElement).toBe(screen.getByLabelText('Item search'));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('a field with real typed text still blocks hiding the tab, so an unregistered form never loses it', async () => {
    vi.useFakeTimers();
    const mod = await import('./auto-update');
    const reload = vi.fn();
    Object.defineProperty(window, 'location', { value: { ...window.location, reload }, configurable: true });
    render(
      <>
        <mod.AutoUpdateLayer />
        <input type="text" aria-label="Supplier name" />
      </>,
    );
    const field = screen.getByLabelText('Supplier name') as HTMLInputElement;
    act(() => {
      field.focus();
      fireEvent.change(field, { target: { value: 'Test Supplier 01' } });
    });
    running.push(mod.startAutoUpdate());
    act(() => (mod.updater.activity(), mod.updater.workerChanged()));
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_200);
    });
    expect(reload).not.toHaveBeenCalled();
    expect(field.value).toBe('Test Supplier 01');
  });

  it('a try for room that the app was closed in the middle of is cleared at the next start (review of #1594)', async () => {
    const gone = vi.fn(async () => true);
    vi.stubGlobal('caches', { delete: gone });
    const { startAutoUpdate } = await import('./auto-update');
    running.push(startAutoUpdate());
    expect(gone.mock.calls).toEqual([['bms-room-probe']]);
  });

  it('startAutoUpdate takes no router any more: a move between screens has no hook left to reload through', async () => {
    const mod = await import('./auto-update');
    expect((mod.startAutoUpdate as (...args: unknown[]) => void).length).toBe(0);
  });
});

describe('a money form holds unsaved work', () => {
  it('while its draft differs from a blank one, until it is finished or closed', async () => {
    const { usePersistedDraft } = await import('../areas/staff/retail/idempotency');
    const { hasUnsavedWork } = await import('./unsaved-work');
    let form: ReturnType<typeof usePersistedDraft<{ lines: string[] }>> | undefined;
    function Cart() {
      form = usePersistedDraft('test-cart', { lines: [] as string[] });
      return null;
    }
    const view = render(<Cart />);
    expect(hasUnsavedWork()).toBe(false);
    act(() => form?.setDraft({ lines: ['Test Item 01'] }));
    expect(hasUnsavedWork()).toBe(true);
    act(() => form?.finish());
    expect(hasUnsavedWork()).toBe(false);
    view.unmount();
    sessionStorage.clear();
    const again = render(<Cart />);
    act(() => form?.setDraft({ lines: ['Test Item 02'] }));
    expect(hasUnsavedWork()).toBe(true);
    again.unmount();
    expect(hasUnsavedWork()).toBe(false);
  });
});

describe('a save on its way (review of #579)', () => {
  /** Node's Request needs a whole address; openapi-fetch builds one from the path. */
  function wholeAddresses() {
    const Base = globalThis.Request;
    vi.stubGlobal('Request', class extends Base {
      constructor(input: RequestInfo | URL, init?: RequestInit) {
        super(typeof input === 'string' && input.startsWith('/') ? `http://localhost${input}` : input, init);
      }
    });
  }

  it('is counted until the call ends, also when a middleware throws or the deploy-gap words end it', async () => {
    wholeAddresses();
    vi.stubGlobal('fetch', async () => new Response('bad gateway', { status: 502, headers: { 'content-type': 'text/html' } }));
    const { api, updatingRetry } = await import('../api/client');
    const { updater } = await import('./auto-update');
    updatingRetry.delayMs = 0;
    let during = -1;
    api.use({
      onRequest() {
        during = updater.writing;
        throw new Error('the session could not be refreshed');
      },
    });
    await expect(api.POST('/api/v1/retail/sales', { body: {} as never })).rejects.toThrow('the session could not be refreshed');
    expect(during).toBe(1);
    expect(updater.writing).toBe(0);
  });

  it('a save answered by the deploy gap ends counted at zero, with its retry', async () => {
    wholeAddresses();
    let calls = 0;
    vi.stubGlobal('fetch', async () => {
      calls++;
      throw new TypeError('Failed to fetch');
    });
    const { api, updatingRetry } = await import('../api/client');
    const { updater } = await import('./auto-update');
    updatingRetry.delayMs = 0;
    await expect(
      api.POST('/api/v1/retail/sales', { body: {} as never, params: { header: { 'Idempotency-Key': 'key-test-1' } } as never }),
    ).rejects.toBeTruthy();
    expect(calls).toBe(2);
    expect(updater.writing).toBe(0);
  });
});

describe('a save that never ends (second review of #579, revised for #1031)', () => {
  // Since issue #1032 (ADR-146) every write the client sends is abandoned at its own WRITE_DEADLINE_MS (30 s), well
  // under WRITE_HOLD_MS (2 minutes): a write that never answers now settles, and so releases the hold, at the
  // deadline, so WRITE_HOLD_MS itself is never reached through this client. It stays as a backstop for anything that
  // calls writeStarted/writeEnded outside the deadlined fetch.
  it('stops blocking every future safe moment at its own deadline, well under the two minute backstop, without becoming a safe moment of its own', async () => {
    vi.useFakeTimers();
    const Base = globalThis.Request;
    vi.stubGlobal('Request', class extends Base {
      constructor(input: RequestInfo | URL, init?: RequestInit) {
        super(typeof input === 'string' && input.startsWith('/') ? `http://localhost${input}` : input, init);
      }
    });
    vi.stubGlobal('fetch', () => new Promise<Response>(() => undefined));
    const { api, WRITE_HOLD_MS } = await import('../api/client');
    const { WRITE_DEADLINE_MS } = await import('../offline/connectivity');
    const { AutoUpdateLayer, updater } = await import('./auto-update');
    expect(WRITE_DEADLINE_MS).toBeLessThan(WRITE_HOLD_MS);
    render(<AutoUpdateLayer />);
    void api.POST('/api/v1/retail/sales', { body: {} as never }).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(0);
    expect(updater.writing).toBe(1);
    // The new worker took over while the save hangs: the update waits for it.
    act(() => (updater.activity(), updater.workerChanged()));
    expect(screen.queryByText('Updating the app')).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(WRITE_DEADLINE_MS - 1);
    });
    expect(updater.writing).toBe(1);
    expect(screen.queryByText('Updating the app')).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(updater.writing).toBe(0);
    // The hang abandoning mid-tap, on a weak network, is exactly the #1031 complaint moved to a fourth trigger: the write
    // force-ending must not itself reload, however long it was held.
    expect(screen.queryByText('Updating the app')).toBeNull();
    // Only the next real safe moment, whenever it comes, finds nothing in the way any more and applies it.
    act(() => updater.trySoon());
    expect(screen.getByText('Updating the app')).toBeTruthy();
  });
});

describe('the update screen never hangs', () => {
  it('a load that fails offers the button', async () => {
    const { AutoUpdateLayer, forceUpdate } = await import('./auto-update');
    render(<AutoUpdateLayer />);
    await act(async () => {
      forceUpdate(() => Promise.reject(new Error('no worker')), () => true);
      await Promise.resolve();
    });
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('a page that was asked to load again and never went offers the button (#1594)', async () => {
    vi.useFakeTimers();
    const { AutoUpdateLayer, forceUpdate } = await import('./auto-update');
    render(<AutoUpdateLayer />);
    await act(async () => {
      forceUpdate(async () => 'reloaded', () => true);
      await vi.advanceTimersByTimeAsync(14_000);
    });
    expect(screen.queryByRole('button')).toBeNull();
    await act(async () => void (await vi.advanceTimersByTimeAsync(2_000)));
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('too old, two minutes of files and then a failed install: the button, no reload into the old app and no second start (#1594)', async () => {
    vi.useFakeTimers();
    let change = () => undefined as void;
    const next = { state: 'installing', addEventListener: (_: string, fn: () => void) => void (change = fn) };
    const reg = { installing: null as object | null, update: vi.fn(async () => void (reg.installing = next)) };
    const { update } = reg;
    Object.defineProperty(window.navigator, 'serviceWorker', { configurable: true, value: { getRegistrations: async () => [reg], addEventListener: vi.fn() } });
    let saved = 0;
    vi.doMock('./update-progress', async (real) => ({ ...(await real<object>()), savedSoFar: () => saved }));
    const { AutoUpdateLayer, forceUpdate } = await import('./auto-update');
    const reload = vi.fn();
    Object.defineProperty(window, 'location', { value: { ...window.location, reload }, configurable: true });
    render(<AutoUpdateLayer />);
    act(() => forceUpdate());
    for (let i = 0; i < 12; i++) {
      saved += 1;
      await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)));
    }
    expect(screen.getByRole('alertdialog', { name: 'Updating the app' })).toBeTruthy();
    next.state = 'redundant';
    await act(async () => {
      change();
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
    // Asked for once more (#1687), and it failed again.
    expect(update).toHaveBeenCalledTimes(2);
    vi.doUnmock('./update-progress');
    Reflect.deleteProperty(window.navigator, 'serviceWorker');
  });

  it('the button stands, and the new version takes over after all: the page goes on without a tap (#1687)', async () => {
    const mod = await import('./auto-update');
    const reload = vi.fn();
    Object.defineProperty(window, 'location', { value: { ...window.location, reload }, configurable: true });
    render(<mod.AutoUpdateLayer />);
    await act(async () => mod.forceUpdate(async () => 'waiting', () => true));
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
    await act(async () => {
      // Touched since, and the one reload of the minute is used up: neither holds back a screen nobody can work under.
      mod.updater.activity();
      mod.updater.workerChanged();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it.each(['typed text in a form that does not register', 'a save on its way'])('the button stands, the new version takes over, and there is %s: nothing loads by itself (#1687)', async (what) => {
    const mod = await import('./auto-update');
    const reload = vi.fn();
    Object.defineProperty(window, 'location', { value: { ...window.location, reload }, configurable: true });
    render(<><form><input aria-label="Name" /></form><mod.AutoUpdateLayer /></>);
    running.push(mod.startAutoUpdate());
    if (what === 'a save on its way') mod.updater.writeStarted();
    else {
      const field = screen.getByLabelText('Name');
      field.focus();
      fireEvent.input(field, { target: { value: 'Test Item 01' } });
      field.blur();
    }
    await act(async () => mod.forceUpdate(async () => 'waiting', () => true));
    await act(async () => {
      mod.updater.activity();
      await mod.workerTookOver();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
  });

  it('a version was ready before the too-old screen came: a later one that takes over under the button is heard as well (#1687)', async () => {
    const mod = await import('./auto-update');
    const reload = vi.fn();
    Object.defineProperty(window, 'location', { value: { ...window.location, reload }, configurable: true });
    render(<mod.AutoUpdateLayer />);
    await act(async () => {
      mod.updater.activity();
      await mod.workerTookOver();
    });
    expect(screen.getByText(/A new version is ready/)).toBeTruthy();
    await act(async () => mod.forceUpdate(async () => 'waiting', () => true));
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    await act(async () => {
      await mod.workerTookOver();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('the same with something unsaved on the page: nothing loads by itself, the button stays (#1687)', async () => {
    const mod = await import('./auto-update');
    const { setUnsavedWork } = await import('./unsaved-work');
    const reload = vi.fn();
    Object.defineProperty(window, 'location', { value: { ...window.location, reload }, configurable: true });
    render(<mod.AutoUpdateLayer />);
    await act(async () => mod.forceUpdate(async () => 'waiting', () => true));
    setUnsavedWork('test-cart', true);
    await act(async () => {
      // Touched since: else the update, free again when the test lets go of the cart, would load the page in the middle of a later test.
      mod.updater.activity();
      mod.updater.workerChanged();
      await new Promise((r) => setTimeout(r, 20));
    });
    setUnsavedWork('test-cart', false);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
  });

  it('the network goes in the middle: the too-old screen says so, and goes on by itself, inside the same minute (#1594)', async () => {
    const mod = await import('./auto-update');
    const reload = vi.fn();
    Object.defineProperty(window, 'location', { value: { ...window.location, reload }, configurable: true });
    render(<mod.AutoUpdateLayer />);
    running.push(mod.startAutoUpdate());
    await act(async () => mod.forceUpdate(async () => { setOnline(false); return 'offline'; }));
    expect(screen.getByRole('alertdialog').textContent).toContain('No internet. The update goes on when the internet is back.');
    expect(screen.queryByRole('button')).toBeNull();
    expect(reload).not.toHaveBeenCalled();
    setOnline(true);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alertdialog', { name: 'Updating the app' })).toBeTruthy();
  });

  it('too old while the server did not answer: it goes on when the server does, though the browser tells of nothing (#1594)', async () => {
    vi.useFakeTimers();
    let answers = false;
    vi.doMock('../offline/connectivity', async (real) => ({ ...(await real<object>()), appKnownOffline: () => !answers }));
    const mod = await import('./auto-update');
    const reload = vi.fn();
    Object.defineProperty(window, 'location', { value: { ...window.location, reload }, configurable: true });
    render(<mod.AutoUpdateLayer />);
    running.push(mod.startAutoUpdate());
    act(() => mod.forceUpdate());
    await act(async () => void (await vi.advanceTimersByTimeAsync(30_000)));
    expect(reload).not.toHaveBeenCalled();
    answers = true;
    await act(async () => void (await vi.advanceTimersByTimeAsync(11_000)));
    expect(reload).toHaveBeenCalledTimes(1);
    vi.doUnmock('../offline/connectivity');
  });
});

describe('a money form after finish and discard', () => {
  it('registers its next draft again', async () => {
    const { usePersistedDraft } = await import('../areas/staff/retail/idempotency');
    const { hasUnsavedWork } = await import('./unsaved-work');
    let form: ReturnType<typeof usePersistedDraft<{ lines: string[] }>> | undefined;
    function Cart() {
      form = usePersistedDraft('test-cart-2', { lines: [] as string[] });
      return null;
    }
    const view = render(<Cart />);
    act(() => form?.setDraft({ lines: ['Test Item 01'] }));
    act(() => form?.finish());
    act(() => form?.discard());
    act(() => form?.setDraft({ lines: ['Test Item 02'] }));
    expect(hasUnsavedWork()).toBe(true);
    view.unmount();
  });
});

describe('a money form kept on screen after finish (second review of #579)', () => {
  it('registers and saves the next cart, with its own key, without a discard', async () => {
    const { usePersistedDraft } = await import('../areas/staff/retail/idempotency');
    const { hasUnsavedWork } = await import('./unsaved-work');
    let form: ReturnType<typeof usePersistedDraft<{ lines: string[] }>> | undefined;
    function Cart() {
      form = usePersistedDraft('test-cart-3', { lines: [] as string[] });
      return null;
    }
    const view = render(<Cart />);
    act(() => form?.setDraft({ lines: ['Test Item 01'] }));
    const firstKey = form?.key;
    act(() => form?.finish());
    expect(hasUnsavedWork()).toBe(false);
    expect(sessionStorage.getItem('retail-draft:test-cart-3')).toBeNull();
    act(() => form?.setDraft({ lines: ['Test Item 02'] }));
    expect(hasUnsavedWork()).toBe(true);
    const kept = JSON.parse(sessionStorage.getItem('retail-draft:test-cart-3') ?? '{}') as { key?: string; draft?: { lines: string[] } };
    expect(kept.draft?.lines).toEqual(['Test Item 02']);
    expect(kept.key).toBe(form?.key);
    expect(kept.key).not.toBe(firstKey);
    view.unmount();
  });

  it('a change after finish that leaves the record as it was starts nothing new', async () => {
    const { usePersistedDraft } = await import('../areas/staff/retail/idempotency');
    const { hasUnsavedWork } = await import('./unsaved-work');
    let form: ReturnType<typeof usePersistedDraft<{ lines: string[] }>> | undefined;
    function Cart() {
      form = usePersistedDraft('test-cart-4', { lines: [] as string[] });
      return null;
    }
    const view = render(<Cart />);
    act(() => form?.setDraft({ lines: ['Test Item 01'] }));
    const key = form?.key;
    act(() => form?.finish());
    act(() => form?.setDraft((d) => ({ ...d })));
    expect(form?.key).toBe(key);
    expect(hasUnsavedWork()).toBe(false);
    expect(sessionStorage.getItem('retail-draft:test-cart-4')).toBeNull();
    view.unmount();
    expect(hasUnsavedWork()).toBe(false);
  });
});

// JUSTIFICATION-A3: #1031's build item 3 (the preload-error path keeps what the person typed) needs its own cases: the main.tsx
// window listener (reportPreloadError and its notice), and the router's own RouteError, each with and without unsaved work.
/** What the router gets for a screen whose file is gone since a newer version came (#1670). */
const lostToUpdate = async () => new (await import('./screen-files')).ScreenFileLost(true, null, async () => undefined);

describe('a screen file could not load, with something unsaved (#1031)', () => {
  it('reportPreloadError shows the plain notice and its button instead of reloading by itself', async () => {
    const { AutoUpdateLayer, reportPreloadError } = await import('./auto-update');
    render(<AutoUpdateLayer />);
    act(() => reportPreloadError());
    expect(screen.getByText('This screen could not open.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Load the page again' })).toBeTruthy();
  });

  it('its button still goes through the one-reload-a-minute claim (#543)', async () => {
    vi.useFakeTimers();
    const { AutoUpdateLayer, reportPreloadError } = await import('./auto-update');
    const { LEAVE_MS } = await import('./stale-app');
    const reload = vi.fn();
    Object.defineProperty(window, 'location', { value: { ...window.location, reload }, configurable: true });
    render(<AutoUpdateLayer />);
    act(() => reportPreloadError());
    await act(async () => {
      screen.getByRole('button', { name: 'Load the page again' }).click();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(reload).toHaveBeenCalledTimes(1);
    // The update screen stands until the page goes (#1594); here it never does, so the notice is back after a while.
    expect(screen.getByRole('alertdialog', { name: 'Updating the app' })).toBeTruthy();
    await act(async () => void (await vi.advanceTimersByTimeAsync(LEAVE_MS)));
    // Claimed a moment ago: a second tap inside the minute does nothing more.
    await act(async () => {
      screen.getByRole('button', { name: 'Load the page again' }).click();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  // The real path (review of #1594, and #1670): the import fails, the file is asked for again and is gone, the server names another build, and
  // what screenFile throws is what RouteError gets.
  const openMissing = async () => {
    document.head.innerHTML = '<meta name="bms-build" content="00000000000000a1">';
    vi.stubGlobal('fetch', vi.fn(async (path: string) => (path === '/app-build.json' ? new Response('{"build":"00000000000000b2"}') : new Response('', { status: 404 }))));
    const { AutoUpdateLayer } = await import('./auto-update');
    const { RouteError, screenFile } = await import('./stale-app');
    const { AGAIN_MS } = await import('./screen-files');
    render(<AutoUpdateLayer />);
    let error: unknown;
    await act(async () => {
      // What Vite makes of an import, as far as it is read: the name of the file (screen-files.ts).
      const load = () => Promise.reject(new Error('Failed to fetch dynamically imported module: /assets/sales-1.js'));
      load.toString = () => '()=>import("./sales-1.js")';
      void screenFile(load).catch((e: unknown) => (error = e));
      // Asked for twice before it is taken for gone, each time up to 200 ms later than the pause says.
      await vi.advanceTimersByTimeAsync(AGAIN_MS[0]! + AGAIN_MS[1]! + 410);
    });
    await act(async () => {
      render(<RouteError {...({ error } as unknown as Parameters<typeof RouteError>[0])} />);
      await vi.advanceTimersByTimeAsync(0);
    });
  };

  const installingPhone = () =>
    Object.defineProperty(window.navigator, 'serviceWorker', {
      configurable: true,
      value: { getRegistrations: async () => [{ update: async () => undefined, installing: { state: 'installing', addEventListener: () => undefined } }], addEventListener: () => undefined },
    });

  it('a missing screen file with nothing unsaved: the update screen stands while the new app is saved, and ends on Try again (#1594)', async () => {
    vi.useFakeTimers();
    installingPhone();
    const reload = vi.fn();
    Object.defineProperty(window, 'location', { value: { ...window.location, reload }, configurable: true });
    await openMissing();
    expect(screen.getAllByRole('progressbar')).toHaveLength(1);
    expect(screen.queryByText('This screen could not open.')).toBeNull();
    await act(async () => void (await vi.advanceTimersByTimeAsync(30_000)));
    expect(screen.getAllByRole('progressbar')).toHaveLength(1);
    expect(reload).not.toHaveBeenCalled();
    await act(async () => void (await vi.advanceTimersByTimeAsync(15 * 60_000)));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    Reflect.deleteProperty(window.navigator, 'serviceWorker');
  });

  // Review of #1594: the claim of one reload a minute ran out during the wait, so the old app that came back started over by itself for ever.
  it.each([
    ['never ends', 0, ''],
    ['fails after 90 s', 90_000, 'redundant'],
    ['takes over after 90 s, and the file is gone from the new version too', 90_000, 'activated'],
  ])('an install that %s: one reload by itself, and the page that comes back has the button and stays (#1594)', async (_, after, end) => {
    vi.useFakeTimers();
    const reload = vi.fn();
    Object.defineProperty(window, 'location', { value: { ...window.location, reload }, configurable: true });
    /** The page opens afresh, in the same tab, and its screen file is missing again. */
    const openPage = async () => {
      running.splice(0).forEach((stop) => stop());
      cleanup();
      vi.resetModules();
      let change = () => undefined as void;
      let took = () => undefined as void;
      const next = { state: 'installing', postMessage: () => undefined, addEventListener: (__: string, fn: () => void) => void (change = fn) };
      const sw = {
        getRegistrations: async () => [{ update: async () => undefined, installing: next }],
        addEventListener: (type: string, fn: () => void) => void (type === 'controllerchange' && (took = fn)),
      };
      Object.defineProperty(window.navigator, 'serviceWorker', { configurable: true, value: sw });
      if (after) {
        const timer = setTimeout(() => {
          next.state = end;
          if (end === 'activated') took();
          else change();
        }, after);
        running.push(() => clearTimeout(timer));
      }
      await openMissing();
    };
    /** Until the page is loaded again, or ten minutes: longer than any wait. */
    const untilReload = async () => {
      const before = reload.mock.calls.length;
      for (let s = 0; s < 600 && reload.mock.calls.length === before; s += 5) await act(async () => void (await vi.advanceTimersByTimeAsync(5_000)));
      return reload.mock.calls.length - before;
    };
    await openPage();
    const began = Date.now();
    expect(await untilReload()).toBe(1);
    expect(Date.now() - began).toBeGreaterThan(60_000);

    await openPage();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Load the page again' })).toBeTruthy();
    expect(await untilReload()).toBe(0);
    expect(screen.queryByRole('alertdialog')).toBeNull();

    // A tap is the person's own, and gives one reload too: the page after it has the button again.
    fireEvent.click(screen.getByRole('button', { name: 'Load the page again' }));
    expect(await untilReload()).toBe(1);
    await openPage();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Load the page again' })).toBeTruthy();
    Reflect.deleteProperty(window.navigator, 'serviceWorker');
  });

  it('a missing screen file, and the network drops for two seconds: still one update screen, not two (review of #1594)', async () => {
    vi.useFakeTimers();
    installingPhone();
    await openMissing();
    for (const online of [false, true]) {
      setOnline(online);
      await act(async () => {
        window.dispatchEvent(new Event(online ? 'online' : 'offline'));
        await vi.advanceTimersByTimeAsync(2_000);
      });
      expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
    }
    expect(screen.getAllByRole('progressbar')).toHaveLength(1);
    Reflect.deleteProperty(window.navigator, 'serviceWorker');
  });

  it('a missing screen file, and the network goes meanwhile: the page says so and goes on when it is back (#1594)', async () => {
    vi.useFakeTimers();
    installingPhone();
    await openMissing();
    setOnline(false);
    await act(async () => {
      window.dispatchEvent(new Event('offline'));
      await vi.advanceTimersByTimeAsync(15 * 60_000);
    });
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.getByText('You are offline. The app will update when you are back online.')).toBeTruthy();
    setOnline(true);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByRole('progressbar')).toBeTruthy();
    Reflect.deleteProperty(window.navigator, 'serviceWorker');
  });

  it('a missing screen file with something unsaved: only the notice, and nothing loads (#1031)', async () => {
    vi.useFakeTimers();
    const { setUnsavedWork } = await import('./unsaved-work');
    setUnsavedWork('test-missing', true);
    await openMissing();
    expect(screen.getAllByText('This screen could not open.')).toHaveLength(1);
    expect(screen.queryByRole('progressbar')).toBeNull();
    setUnsavedWork('test-missing', false);
  });

  it("RouteError never auto-reloads a stale screen while something is unsaved: it defers to the one shared notice, never a second screen of its own (rule 32)", async () => {
    const { RouteError } = await import('./stale-app');
    const { AutoUpdateLayer } = await import('./auto-update');
    const { setUnsavedWork } = await import('./unsaved-work');
    // Set before the first render: RouteError decides whether to reload itself once, on mount.
    setUnsavedWork('test-route-error', true);
    try {
      const view = render(
        <>
          <AutoUpdateLayer />
          <RouteError {...({ error: await lostToUpdate() } as unknown as Parameters<typeof RouteError>[0])} />
        </>,
      );
      expect(screen.getByText('This screen could not open.')).toBeTruthy();
      expect(screen.queryByText('Updating the app')).toBeNull();
      expect(screen.getByRole('button', { name: 'Load the page again' })).toBeTruthy();
      expect(screen.getAllByText('This screen could not open.')).toHaveLength(1);
      // RouteError itself renders nothing: the only notice on screen is AutoUpdateLayer's.
      expect(view.container.querySelector('[role="alert"]')).toBeNull();
    } finally {
      setUnsavedWork('test-route-error', false);
    }
  });

  it('RouteError still reloads a stale screen by itself with nothing unsaved, as before #1031', async () => {
    const { RouteError } = await import('./stale-app');
    const reload = vi.fn();
    Object.defineProperty(window, 'location', { value: { ...window.location, reload }, configurable: true });
    await act(async () => {
      render(<RouteError {...({ error: await lostToUpdate() } as unknown as Parameters<typeof RouteError>[0])} />);
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(screen.getByRole('alertdialog', { name: 'Updating the app' })).toBeTruthy();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('a screen file that never came shows the same update screen on a tap, and by itself once the server answers (#1594)', async () => {
    const { ScreenNotSaved } = await import('./stale-app');
    const reload = vi.fn();
    Object.defineProperty(window, 'location', { value: { ...window.location, reload }, configurable: true });
    document.head.innerHTML = '<meta name="bms-build" content="00000000000000a1">';
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"build":"00000000000000b2"}')));
    for (const begin of [() => screen.getByRole('button', { name: 'Load the page again' }).click(), () => window.dispatchEvent(new Event('online'))]) {
      render(<ScreenNotSaved />);
      await act(async () => {
        begin();
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(screen.getByRole('alertdialog', { name: 'Updating the app' })).toBeTruthy();
      expect(screen.queryByRole('button')).toBeNull();
      cleanup();
    }
    expect(reload).toHaveBeenCalledTimes(2);
  });

  // JUSTIFICATION-A3: review of #1031 found a real gap (the offline-then-online listener was never gated on unsaved work,
  // same as the render path already is), so this is the smallest test proving the fix rather than a new mechanism.
  it('RouteError never reloads when the network returns while something is unsaved, even though it rendered nothing to say so', async () => {
    setOnline(false);
    const { RouteError } = await import('./stale-app');
    const { setUnsavedWork } = await import('./unsaved-work');
    const reload = vi.fn();
    Object.defineProperty(window, 'location', { value: { ...window.location, reload }, configurable: true });
    setUnsavedWork('test-route-error-offline', true);
    try {
      render(<RouteError {...({ error: await lostToUpdate() } as unknown as Parameters<typeof RouteError>[0])} />);
      setOnline(true);
      await act(async () => {
        window.dispatchEvent(new Event('online'));
        await new Promise((r) => setTimeout(r, 0));
      });
      expect(reload).not.toHaveBeenCalled();
    } finally {
      setUnsavedWork('test-route-error-offline', false);
    }
  });

  // Issue #1709: a form that never registered is seen by the page itself.
  const typeInPlainForm = () => {
    render(<form aria-label="Plain"><input aria-label="Name" /></form>);
    fireEvent.input(screen.getByLabelText('Name'), { target: { value: 'Test Item 01' } });
  };
  const comeBackOnline = () =>
    act(async () => {
      setOnline(true);
      window.dispatchEvent(new Event('online'));
      await new Promise((r) => setTimeout(r, 20));
    });

  it('a screen that is not saved on the phone never loads by itself over text typed in a form that does not register (#1709)', async () => {
    const { ScreenNotSaved } = await import('./stale-app');
    const { startAutoUpdate } = await import('./auto-update');
    const reload = vi.fn();
    Object.defineProperty(window, 'location', { value: { ...window.location, reload }, configurable: true });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"build":"00000000000000b2"}')));
    running.push(startAutoUpdate());
    typeInPlainForm();
    render(<ScreenNotSaved />);
    await comeBackOnline();
    expect(reload).not.toHaveBeenCalled();
    screen.getByLabelText('Name').remove();
    await comeBackOnline();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('a new version never loads by itself over text typed in a form that does not register: the shared notice stands (#1709)', async () => {
    const { RouteError } = await import('./stale-app');
    const { AutoUpdateLayer, startAutoUpdate } = await import('./auto-update');
    const reload = vi.fn();
    Object.defineProperty(window, 'location', { value: { ...window.location, reload }, configurable: true });
    running.push(startAutoUpdate());
    typeInPlainForm();
    const error = await lostToUpdate();
    await act(async () => {
      render(<><AutoUpdateLayer /><RouteError {...({ error } as unknown as Parameters<typeof RouteError>[0])} /></>);
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(screen.getAllByText('This screen could not open.')).toHaveLength(1);
    expect(reload).not.toHaveBeenCalled();
  });

  it('typed after a new version waited for the internet: its return loads nothing, the button stays (#1709)', async () => {
    const { RouteError } = await import('./stale-app');
    const { startAutoUpdate } = await import('./auto-update');
    const reload = vi.fn();
    Object.defineProperty(window, 'location', { value: { ...window.location, reload }, configurable: true });
    running.push(startAutoUpdate());
    setOnline(false);
    render(<RouteError {...({ error: await lostToUpdate() } as unknown as Parameters<typeof RouteError>[0])} />);
    typeInPlainForm();
    const { OFFLINE_MESSAGE, UNSAVED_WORDS } = await import('./stale-app');
    expect(screen.getByRole('alert').textContent).toContain(OFFLINE_MESSAGE);
    await comeBackOnline();
    expect(screen.getByRole('alert').textContent).toContain('A new version of the app is ready.');
    expect(reload).not.toHaveBeenCalled();
    const tap = () =>
      act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Load the page again' }));
        await new Promise((r) => setTimeout(r, 20));
      });
    await tap();
    expect(screen.getByRole('alert').textContent).toContain(UNSAVED_WORDS);
    // The second tap of a double one comes too soon to have read them.
    await tap();
    expect(reload).not.toHaveBeenCalled();
    const later = performance.now() + 1_100;
    const clock = vi.spyOn(performance, 'now').mockReturnValue(later);
    reload.mockImplementationOnce(() => {
      throw new Error('the page did not go');
    });
    await tap();
    clock.mockRestore();
    expect(reload).toHaveBeenCalledTimes(1);
    // It could not finish: one tap on Try again loads, with nothing said where nobody can see it.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(reload).toHaveBeenCalledTimes(2);
  });
});

// #1519: what an iPhone does that no visibilitychange tells, the worker that took over unannounced, and the cover over the change.
describe('opened or come back to, with a service worker (#1519)', () => {
  const OLD = '00000000000000a1';
  const NEW = '00000000000000b2';
  const reload = vi.fn();
  const listeners: Record<string, ((e: unknown) => void)[]> = {};
  let mark: { build: string; previous: string | null; older?: string[] };
  const answer = (body: unknown) => ({ json: async () => body, status: 200 });

  async function start() {
    vi.useFakeTimers();
    Reflect.deleteProperty(document, 'visibilityState');
    reload.mockReset();
    document.head.innerHTML = `<meta name="bms-build" content="${OLD}">`;
    Object.defineProperty(window, 'location', { value: { ...window.location, reload }, configurable: true });
    listeners.message = [];
    mark = { build: OLD, previous: null };
    Object.defineProperty(window.navigator, 'serviceWorker', {
      configurable: true,
      value: { controller: {}, addEventListener: (type: string, fn: (e: unknown) => void) => void (listeners[type] ??= []).push(fn) },
    });
    const own = { match: async (path: string) => (path === '/offline-files.json' ? answer({ build: mark.build, shell: [], required: [] }) : answer({})) };
    vi.stubGlobal('caches', { has: async () => true, open: async () => own, match: async () => answer(mark) });
    const mod = await import('./auto-update');
    render(<mod.AutoUpdateLayer />);
    running.push(mod.startAutoUpdate());
    return mod;
  }
  const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

  afterEach(() => {
    Reflect.deleteProperty(window.navigator, 'serviceWorker');
    document.head.innerHTML = '';
  });

  it('a version that arrives after the opening takes over by itself: the cover, then the reload, and no notice', async () => {
    const mod = await start();
    await pass(30_000);
    act(() => mod.updater.workerChanged());
    expect(screen.getByText('Updating the app')).toBeTruthy();
    expect(screen.queryByText(mod.NOTICE_WORDS)).toBeNull();
    await pass(mod.COVER_LEAD_MS);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(JSON.parse(sessionStorage.getItem('bms.updateCover') ?? '{}')).toMatchObject({ y: 0 });
  });

  it.each(['click', 'input', 'change', 'wheel', 'scroll', 'keydown', 'pointerdown'])('a %s first: only the notice, and nothing reloads', async (type) => {
    const mod = await start();
    document.dispatchEvent(new Event(type));
    act(() => mod.updater.workerChanged());
    await pass(10_000);
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByText(mod.NOTICE_WORDS)).toBeTruthy();
  });

  it('a touch on the cover calls it off, and the notice says it is waiting', async () => {
    const mod = await start();
    act(() => mod.updater.workerChanged());
    act(() => void document.dispatchEvent(new Event('pointerdown')));
    await pass(mod.COVER_LEAD_MS);
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByText(mod.NOTICE_WORDS)).toBeTruthy();
  });

  // #1541: a release brought a second worker of the build the page had just opened, and the notice showed again for it.
  /** The worker in charge says this build when it is asked; one from before #1541 (null) says nothing. */
  const inCharge = (says: string | null) => Object.assign(window.navigator.serviceWorker.controller as object, {
    postMessage: (asked: { type: string }, [port]: MessagePort[]) => void (asked.type === 'BMS_WHICH_BUILD' && says && port!.postMessage(says)),
  });
  /** The answer comes through a real message port, which the fake clock does not move. */
  const answered = () => act(async () => {
    vi.useRealTimers();
    await new Promise((done) => setTimeout(done, 50));
  });

  it.each([
    ['of the build on the page: nothing is said and nothing reloads', OLD, false],
    ['of another build: the notice shows', NEW, true],
  ])('a new worker %s', async (_, build, told) => {
    const mod = await start();
    inCharge(build);
    document.dispatchEvent(new Event('pointerdown'));
    void mod.workerTookOver();
    await answered();
    expect(screen.queryByText(mod.NOTICE_WORDS) !== null).toBe(told);
    expect(mod.updater.ready).toBe(told);
    expect(reload).not.toHaveBeenCalled();
  });

  it('a worker from before that, which does not say its build, is a new version as before', async () => {
    const mod = await start();
    inCharge(null);
    document.dispatchEvent(new Event('pointerdown'));
    void mod.workerTookOver();
    await pass(1_600);
    expect(screen.getByText(mod.NOTICE_WORDS)).toBeTruthy();
  });

  it('the notice goes when the worker in charge is of the build on the page after all', async () => {
    const mod = await start();
    document.dispatchEvent(new Event('pointerdown'));
    act(() => mod.updater.workerChanged());
    expect(screen.getByText(mod.NOTICE_WORDS)).toBeTruthy();
    inCharge(OLD);
    void mod.workerTookOver();
    await answered();
    expect(screen.queryByText(mod.NOTICE_WORDS)).toBeNull();
  });

  it('a clock that stood still with the page in sight (the camera, a photo picker) is no return: it only asks', async () => {
    const mod = await start();
    const update = vi.fn(async () => undefined);
    mod.setWorkerRegistration({ active: { state: 'activated' }, update } as unknown as ServiceWorkerRegistration);
    document.dispatchEvent(new Event('pointerdown'));
    act(() => mod.updater.workerChanged());
    await pass(20_000);
    const asked = update.mock.calls.length;
    vi.setSystemTime(Date.now() + 9 * 3_600_000);
    act(() => void window.dispatchEvent(new Event('focus')));
    await pass(5_000);
    expect(update.mock.calls.length).toBeGreaterThan(asked);
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByText(mod.NOTICE_WORDS)).toBeTruthy();
  });

  const see = (state: 'hidden' | 'visible') => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
  };

  // WebKit answers no later question once one was asked by a page that is leaving, so whoever reloads, that page asks nothing.
  it('asks nothing from pagehide on, also when the last visibility change says visible, and asks again once the page is shown', async () => {
    const mod = await start();
    const update = vi.fn(async () => undefined);
    mod.setWorkerRegistration({ active: { state: 'activated' }, update } as unknown as ServiceWorkerRegistration);
    await pass(10_000);
    const asked = update.mock.calls.length;
    window.dispatchEvent(new Event('pagehide'));
    vi.setSystemTime(Date.now() + 9 * 3_600_000);
    see('visible');
    act(() => void window.dispatchEvent(new Event('online')));
    await pass(1_000);
    expect(update).toHaveBeenCalledTimes(asked);
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    await pass(1_000);
    expect(update).toHaveBeenCalledTimes(asked + 1);
  });

  // The phone sleeps through the reload: the page is still there, cover and all, when the person comes back.
  it.each([5_000, 20_000, 50_000, 9 * 3_600_000])('a reload the phone slept through, back after %i ms: asked for once more at once, and the cover never stays', async (away) => {
    const mod = await start();
    window.stop = vi.fn();
    document.dispatchEvent(new Event('pointerdown'));
    act(() => mod.updater.workerChanged());
    see('hidden');
    await pass(mod.HIDDEN_LEAD_MS);
    expect(reload).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + away);
    see('visible');
    expect(reload).toHaveBeenCalledTimes(2);
    // That one is lost too: the cover goes by itself, the reload with it, and the app is usable.
    await pass(mod.COVER_MAX_MS + 300);
    expect(screen.queryByText('Updating the app')).toBeNull();
    expect(screen.getByText(mod.NOTICE_WORDS)).toBeTruthy();
    expect(window.stop).toHaveBeenCalled();
    expect(sessionStorage.getItem('bms.updateCover')).toBeNull();
    // The next returns start no third in a row, and leave no cover either.
    see('hidden');
    see('visible');
    await pass(mod.COVER_MAX_MS + 1_000);
    expect(screen.queryByText('Updating the app')).toBeNull();
  });

  it('back from a lost reload with something unsaved: the cover goes at once and nothing is asked for', async () => {
    const mod = await start();
    window.stop = vi.fn();
    document.dispatchEvent(new Event('pointerdown'));
    act(() => mod.updater.workerChanged());
    see('hidden');
    await pass(mod.HIDDEN_LEAD_MS);
    const { setUnsavedWork } = await import('./unsaved-work');
    act(() => setUnsavedWork('late', true));
    see('visible');
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Updating the app')).toBeNull();
  });

  it('the cover has a limit of its own, whoever comes back or not, and a page that sleeps does not use it up', async () => {
    const mod = await start();
    act(() => mod.updater.workerChanged());
    await pass(mod.COVER_LEAD_MS);
    expect(reload).toHaveBeenCalledTimes(1);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    await pass(60_000);
    expect(screen.getByText('Updating the app')).toBeTruthy();
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    await pass(mod.COVER_MAX_MS);
    expect(screen.queryByText('Updating the app')).toBeNull();
  });

  it.each(['return', 'leave', 'idle'])('Feedback half filled, then a %s: never reloaded away, though the focus is on a radio button', async (moment) => {
    const mod = await start();
    const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
    const { FeedbackForm } = await import('../areas/staff/feedback/page');
    render(<QueryClientProvider client={new QueryClient()}><FeedbackForm from={() => null} /></QueryClientProvider>);
    fireEvent.change(screen.getByLabelText('Your message'), { target: { value: 'The list is slow' } });
    const kind = screen.getByLabelText(/A problem/);
    kind.focus();
    fireEvent.click(kind);
    if (moment !== 'idle') {
      see('hidden');
      if (moment === 'return') {
        await pass(30_000);
        see('visible');
        await pass(20_000);
      }
    }
    act(() => mod.updater.workerChanged());
    await pass(moment === 'idle' ? mod.IDLE_MS + 5_000 : 60_000);
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByText(mod.NOTICE_WORDS)).toBeTruthy();
    expect((screen.getByLabelText('Your message') as HTMLTextAreaElement).value).toBe('The list is slow');
  });

  it('a form that registers nothing is held the same way until it is left; Update now is the person\'s own choice', async () => {
    const mod = await start();
    const { createMemoryHistory } = await import('@tanstack/react-router');
    const { followPages } = await import('./page-work');
    const history = createMemoryHistory({ initialEntries: ['/form'] });
    running.push(followPages(history));
    render(<form><label>Name<input defaultValue="" /></label></form>);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Test Item 01' } });
    see('hidden');
    await pass(30_000);
    see('visible');
    await pass(20_000);
    act(() => mod.updater.workerChanged());
    await pass(60_000);
    expect(reload).not.toHaveBeenCalled();
    history.push('/elsewhere');
    see('hidden');
    await pass(mod.HIDDEN_LEAD_MS);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  // Asked in the review of #1738, for #1734.
  it.each(['refuses', 'drops'])('a save without an answer whose mark the storage %s: the update waits for the person, who is told first', async (how) => {
    const mod = await start();
    const { keyIsRecorded } = await import('../api/sent-keys');
    const real = Storage.prototype.setItem;
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (!key.startsWith('bms-key-sent:')) return real.call(this, key, value);
      if (how === 'refuses') throw new DOMException('full', 'QuotaExceededError');
    });
    running.push(() => full.mockRestore());
    keyIsRecorded('k');
    act(() => mod.updater.workerChanged());
    see('hidden');
    await pass(30_000);
    see('visible');
    await pass(4 * 60_000);
    expect(reload).not.toHaveBeenCalled();
    const tap = () => act(() => void fireEvent.click(screen.getByRole('button', { name: 'Update now' })));
    tap();
    tap();
    await pass(2_000);
    expect(screen.getByText(mod.NOTICE_NO_ANSWER_HINT)).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
    tap();
    await pass(5_000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('a save without an answer whose mark is stored holds no update up: the next page finds the mark', async () => {
    const mod = await start();
    (await import('../api/sent-keys')).keyIsRecorded('k');
    act(() => mod.updater.workerChanged());
    see('hidden');
    await pass(5_000);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem('bms-key-sent:k')).not.toBeNull();
  });

  it('a page that slept through two releases, neither announced, is found', async () => {
    const mod = await start();
    mark = { build: NEW, previous: '00000000000000c3', older: ['00000000000000c3', OLD] };
    act(() => listeners.message?.forEach((fn) => fn({ data: { type: 'BMS_OFFLINE_SAVED' } })));
    await pass(mod.COVER_LEAD_MS + 100);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('ready already, and nobody tells of the takeover under the button of the too-old screen: the next look goes on (#1709)', async () => {
    const mod = await start();
    act(() => {
      mod.updater.activity();
      mod.updater.workerChanged();
    });
    expect(screen.getByText(mod.NOTICE_WORDS)).toBeTruthy();
    await act(async () => mod.forceUpdate(async () => 'waiting', () => true));
    const look = () =>
      act(async () => {
        listeners.message?.forEach((tell) => tell({ data: { type: 'BMS_OFFLINE_SAVED' } }));
        await vi.advanceTimersByTimeAsync(100);
      });
    await look();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    mark = { build: NEW, previous: OLD };
    // With text on the page the button stays.
    render(<form aria-label="Plain"><input aria-label="Name" /></form>);
    fireEvent.input(screen.getByLabelText('Name'), { target: { value: 'Test Item 01' } });
    await look();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    screen.getByLabelText('Name').remove();
    await look();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.getByRole('alertdialog', { name: 'Updating the app' })).toBeTruthy();
  });

  it('a browser that never answers when asked for a new version holds nothing up: a worker that comes is taken, and the next return asks again', async () => {
    const mod = await start();
    const update = vi.fn(() => new Promise<void>(() => {}));
    mod.setWorkerRegistration({ active: { state: 'activated' }, update } as unknown as ServiceWorkerRegistration);
    await pass(3_000);
    expect(update).toHaveBeenCalledTimes(1);
    see('hidden');
    await pass(20_000);
    see('visible');
    await pass(100);
    expect(update).toHaveBeenCalledTimes(2);
    mark = { build: NEW, previous: OLD };
    act(() => listeners.message?.forEach((tell) => tell({ data: { type: 'BMS_OFFLINE_SAVED' } })));
    await pass(mod.COVER_LEAD_MS + mod.UNANSWERED_MS + 100);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('nothing is asked of the browser while the page reloads, and a question still open is answered first', async () => {
    const mod = await start();
    let answer = () => {};
    const update = vi.fn(() => new Promise<void>((done) => void (answer = done)));
    mod.setWorkerRegistration({ active: { state: 'activated' }, update } as unknown as ServiceWorkerRegistration);
    await pass(2_100);
    expect(update).toHaveBeenCalledTimes(1);
    act(() => mod.updater.workerChanged());
    await pass(mod.COVER_LEAD_MS + 1_000);
    expect(reload).not.toHaveBeenCalled();
    answer();
    await pass(10);
    expect(reload).toHaveBeenCalledTimes(1);
    // WebKit tells a page that goes away of one more visibilitychange.
    see('visible');
    act(() => mod.updater.serverBuild('sha-new0002'));
    await pass(1_000);
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('a question the browser never answers holds the reload back for a moment only', async () => {
    const mod = await start();
    mod.setWorkerRegistration({ active: { state: 'activated' }, update: () => new Promise<void>(() => {}) } as unknown as ServiceWorkerRegistration);
    await pass(2_100);
    act(() => mod.updater.workerChanged());
    await pass(mod.COVER_LEAD_MS + mod.UNANSWERED_MS);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('with no worker the new page comes over the network, so its reload gets longer before the cover goes', async () => {
    const mod = await start();
    Object.defineProperty(window.navigator, 'serviceWorker', { configurable: true, value: undefined });
    act(() => mod.updater.workerChanged(true));
    await pass(mod.COVER_LEAD_MS + mod.COVER_MAX_MS + 1_000);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Updating the app')).toBeTruthy();
    await pass(mod.COVER_NETWORK_MAX_MS);
    expect(screen.queryByText('Updating the app')).toBeNull();
    expect(screen.getByText(mod.NOTICE_WORDS)).toBeTruthy();
  });

  it('a page the Back button restored is a return', async () => {
    const mod = await start();
    document.dispatchEvent(new Event('pointerdown'));
    act(() => mod.updater.workerChanged());
    act(() => void window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true })));
    await pass(mod.COVER_LEAD_MS);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('a worker that took over with nobody told is found when it says its build is saved', async () => {
    const mod = await start();
    mark = { build: NEW, previous: OLD };
    listeners.message?.forEach((tell) => tell({ data: { type: 'BMS_OFFLINE_SAVED' } }));
    await pass(mod.COVER_LEAD_MS + 50);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('a page newer than its worker (a forced reload) is never taken for the old one', async () => {
    const mod = await start();
    mark = { build: NEW, previous: '00000000000000c3' };
    listeners.message?.forEach((tell) => tell({ data: { type: 'BMS_OFFLINE_SAVED' } }));
    await pass(mod.COVER_LEAD_MS + 50);
    expect(reload).not.toHaveBeenCalled();
  });

  it('a new worker left waiting by a busy old one is asked again to take over, until it has', async () => {
    const mod = await start();
    const postMessage = vi.fn();
    const reg = { active: { state: 'activated' }, waiting: { state: 'installed', postMessage } as unknown, update: async () => undefined, addEventListener: vi.fn() };
    mod.setWorkerRegistration(reg as unknown as ServiceWorkerRegistration);
    await pass(2_000);
    expect(postMessage).toHaveBeenCalledTimes(2);
    expect(postMessage).toHaveBeenCalledWith({ type: 'BMS_TAKE_OVER' });
    reg.waiting = null;
    await pass(20_000);
    expect(postMessage).toHaveBeenCalledTimes(2);
  });

  it('a session being renewed holds it, and it follows as soon as that is done', async () => {
    const mod = await start();
    let renewing = true;
    mod.startAutoUpdate(() => renewing);
    act(() => mod.updater.workerChanged());
    await pass(5_000);
    expect(reload).not.toHaveBeenCalled();
    renewing = false;
    await pass(1_000 + mod.COVER_LEAD_MS);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

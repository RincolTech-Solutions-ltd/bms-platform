import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type PushApi, PushError } from '../api/push';
import { AGAIN_MS, LOOK_MS, PushFailed, QUESTION_MS, READY_MS, TRIES, TRY_MS, type PushEnv, type PushSubscriptionLike, blockedHelp, browserEnv, createPush, keyBytes } from './push';

// The rules of "Notifications on this device" (ADR-050), with a fake browser and a fake server: the permission question is asked
// only by enable(), first of all in the tap, never by state() or sync(); a refusal is a state and not an error; a subscription made under an old server key
// is made again; and the server hears about the device only after the browser has made the subscription. Fabricated keys.

const KEY = 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4';

function subscription(endpoint: string, key: Uint8Array = keyBytes(KEY)): PushSubscriptionLike & { unsubscribed: boolean } {
  const self = {
    endpoint,
    unsubscribed: false,
    options: { applicationServerKey: key.slice().buffer as ArrayBuffer },
    toJSON: () => ({ endpoint, keys: { p256dh: 'test-p256dh-value', auth: 'test-auth-value' } }),
    unsubscribe: () => {
      self.unsubscribed = true;
      return Promise.resolve(true);
    },
  };
  return self;
}

function setup(over: { permission?: NotificationPermission; granted?: NotificationPermission; existing?: PushSubscriptionLike | null; supported?: boolean; enabled?: boolean; noWorker?: boolean } = {}) {
  let permission: NotificationPermission = over.permission ?? 'default';
  let current: PushSubscriptionLike | null = over.existing ?? null;
  const made = subscription('https://push.example.test/made');
  const subscribe = vi.fn((options: { userVisibleOnly: boolean; applicationServerKey: Uint8Array }) => {
    void options;
    current = made;
    return Promise.resolve(made);
  });
  const requestPermission = vi.fn(() => {
    permission = over.granted ?? 'granted';
    return Promise.resolve(permission);
  });
  const env: PushEnv = {
    supported: () => over.supported ?? true,
    permission: () => permission,
    requestPermission,
    registration: () => Promise.resolve(over.noWorker ? null : { pushManager: { getSubscription: () => Promise.resolve(current), subscribe } }),
  };
  const api: PushApi = {
    config: vi.fn(() => Promise.resolve({ enabled: over.enabled ?? true, publicKey: KEY })),
    list: vi.fn(() => Promise.resolve([])),
    subscribe: vi.fn(() => Promise.resolve({ id: 'd1' })),
    unsubscribe: vi.fn(() => Promise.resolve()),
    remove: vi.fn(() => Promise.resolve()),
  };
  return { push: createPush(env, api), env, api, subscribe, requestPermission, made };
}

beforeEach(async () => {
  // What the module keeps of this device goes with a sign-out.
  await setup().push.forget();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('what the switch shows', () => {
  it('is unsupported where the browser cannot, and never asks for anything', async () => {
    const { push, requestPermission, api } = setup({ supported: false });
    expect(await push.state()).toBe('unsupported');
    expect(requestPermission).not.toHaveBeenCalled();
    expect(api.config).not.toHaveBeenCalled();
  });

  it('is not offered when the server has push off', async () => {
    expect(await setup({ enabled: false }).push.state()).toBe('not_offered');
  });

  it('is blocked after a refusal, and off with no subscription', async () => {
    expect(await setup({ permission: 'denied' }).push.state()).toBe('blocked');
    expect(await setup({ permission: 'default' }).push.state()).toBe('off');
    expect(await setup({ permission: 'granted' }).push.state()).toBe('off');
  });

  it('is on only when the server lists this device for the person signed in', async () => {
    const { push, api } = setup({ permission: 'granted', existing: subscription('https://push.example.test/one') });
    // The browser holds a subscription, but the server was never told.
    expect(await push.state()).toBe('off');
    vi.mocked(api.list).mockResolvedValue([{ id: 'd1' }]);
    // Looking waits for the quiet registering that runs as the staff area opens.
    const quiet = push.sync();
    expect(await push.state()).toBe('on');
    await quiet;
    // The device moved to another person, or was removed: this person's list has others only.
    vi.mocked(api.list).mockResolvedValue([{ id: 'd2' }]);
    expect(await push.state()).toBe('off');
  });

  it('never asks the browser for permission just by looking', async () => {
    const { push, requestPermission } = setup({ permission: 'default' });
    await push.state();
    await push.sync();
    expect(requestPermission).not.toHaveBeenCalled();
  });
});

describe('turning it on', () => {
  it('asks for permission on the tap, subscribes under the server key and tells the server', async () => {
    const { push, requestPermission, subscribe, api } = setup();
    expect(await push.enable()).toBe('on');
    expect(requestPermission).toHaveBeenCalledTimes(1);
    const options = subscribe.mock.calls[0]?.[0];
    expect(options?.userVisibleOnly).toBe(true);
    expect(Array.from(options?.applicationServerKey ?? [])).toEqual(Array.from(keyBytes(KEY)));
    expect(api.subscribe).toHaveBeenCalledWith({ endpoint: 'https://push.example.test/made', keys: { p256dh: 'test-p256dh-value', auth: 'test-auth-value' } });
  });

  it('does not ask again when permission is already granted, and reuses the subscription it has', async () => {
    const existing = subscription('https://push.example.test/existing');
    const { push, requestPermission, subscribe, api } = setup({ permission: 'granted', existing });
    expect(await push.enable()).toBe('on');
    expect(requestPermission).not.toHaveBeenCalled();
    expect(subscribe).not.toHaveBeenCalled();
    expect(api.subscribe).toHaveBeenCalledWith(expect.objectContaining({ endpoint: 'https://push.example.test/existing' }));
  });

  it('says blocked after a refusal and tells the server nothing', async () => {
    const refused = setup({ granted: 'denied' });
    expect(await refused.push.enable()).toBe('blocked');
    expect(refused.api.subscribe).not.toHaveBeenCalled();
    const already = setup({ permission: 'denied' });
    expect(await already.push.enable()).toBe('blocked');
    expect(already.requestPermission).not.toHaveBeenCalled();
    // Closing the question without answering leaves it off, and asks nothing more.
    const dismissed = setup({ granted: 'default' });
    expect(await dismissed.push.enable()).toBe('off');
  });

  it('makes the subscription again when the server changed its key', async () => {
    const stale = subscription('https://push.example.test/stale', new Uint8Array([1, 2, 3]));
    const { push, subscribe } = setup({ permission: 'granted', existing: stale });
    expect(await push.enable()).toBe('on');
    expect((stale as unknown as { unsubscribed: boolean }).unsubscribed).toBe(true);
    expect(subscribe).toHaveBeenCalledTimes(1);
  });

  it('does nothing when the server has push off or the browser cannot', async () => {
    const off = setup({ enabled: false });
    expect(await off.push.enable()).toBe('not_offered');
    expect(off.api.subscribe).not.toHaveBeenCalled();
    expect(await setup({ supported: false }).push.enable()).toBe('unsupported');
  });
});

describe('turning it off, signing out and coming back', () => {
  it('removes the device from the server and then drops the browser subscription', async () => {
    const existing = subscription('https://push.example.test/one');
    const { push, api } = setup({ permission: 'granted', existing });
    expect(await push.disable()).toBe('off');
    expect(api.unsubscribe).toHaveBeenCalledWith('https://push.example.test/one');
    expect((existing as unknown as { unsubscribed: boolean }).unsubscribed).toBe(true);
  });

  it('on sign-out tells the server only, and keeps the browser subscription', async () => {
    const existing = subscription('https://push.example.test/one');
    const { push, api } = setup({ permission: 'granted', existing });
    await push.forget();
    expect(api.unsubscribe).toHaveBeenCalledWith('https://push.example.test/one');
    expect((existing as unknown as { unsubscribed: boolean }).unsubscribed).toBe(false);
  });

  it('registers a device that already has permission and a subscription under whoever is now signed in, quietly', async () => {
    const existing = subscription('https://push.example.test/one');
    const { push, api, requestPermission } = setup({ permission: 'granted', existing });
    await push.sync();
    expect(api.subscribe).toHaveBeenCalledWith(expect.objectContaining({ endpoint: 'https://push.example.test/one' }));
    expect(requestPermission).not.toHaveBeenCalled();
    // No permission, or no subscription: nothing is registered.
    const none = setup({ permission: 'default', existing });
    await none.push.sync();
    expect(none.api.subscribe).not.toHaveBeenCalled();
    const nosub = setup({ permission: 'granted', existing: null });
    await nosub.push.sync();
    expect(nosub.api.subscribe).not.toHaveBeenCalled();
  });

  it('never shows an error from the quiet paths', async () => {
    const { push, api } = setup({ permission: 'granted', existing: subscription('https://push.example.test/one') });
    (api.subscribe as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('offline'));
    (api.unsubscribe as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('offline'));
    await expect(push.sync()).resolves.toBeUndefined();
    await expect(push.forget()).resolves.toBeUndefined();
  });
});

describe('a page with no service worker', () => {
  it('lets sign-out, turning off, looking and syncing complete without one', async () => {
    const { push, api } = setup({ permission: 'granted', noWorker: true });
    await expect(push.forget()).resolves.toBeUndefined();
    await expect(push.sync()).resolves.toBeUndefined();
    expect(await push.disable()).toBe('off');
    expect(await push.state()).toBe('off');
    expect(api.unsubscribe).not.toHaveBeenCalled();
    await expect(push.enable()).rejects.toMatchObject({ code: 'worker', message: 'BMS is still getting ready, so wait a moment and try again.' });
  });
});

describe('the server key', () => {
  it('is decoded from unpadded base64url to the 65 bytes of a P-256 point', () => {
    const bytes = keyBytes(KEY);
    expect(bytes.length).toBe(65);
    expect(bytes[0]).toBe(4);
  });
});

describe('a device that is on is never said to have failed (issue #1779)', () => {
  /** A server that stores the device and whose answers are lost on the way back, `lost` times. */
  function storing(lost: number, listed = true) {
    const all = setup({ permission: 'granted' });
    const rows = new Set(['another']);
    let left = lost;
    vi.mocked(all.api.subscribe).mockImplementation(() => {
      rows.add('mine');
      return left-- > 0 ? Promise.reject(new TypeError('Load failed')) : Promise.resolve({ id: 'mine' });
    });
    vi.mocked(all.api.list).mockImplementation(() => (listed ? Promise.resolve([...rows].map((id) => ({ id }))) : Promise.reject(new TypeError('Load failed'))));
    return { ...all, rows };
  }
  /** Runs `work` with the clock moved on, and says how it ended and how long it took. */
  async function timed<T>(work: () => Promise<T>) {
    vi.useFakeTimers();
    const from = Date.now();
    let end: { value?: T; error?: unknown; took: number } | undefined;
    work().then((value) => (end = { value, took: Date.now() - from }), (error: unknown) => (end = { error, took: Date.now() - from }));
    for (let i = 0; i < 1500 && !end; i++) await vi.advanceTimersByTimeAsync(100);
    if (!end) throw new Error('never ended');
    return end;
  }

  it('sends the device again when the answer was lost after the server stored it', async () => {
    const { push, api } = storing(1);
    expect((await timed(() => push.enable())).value).toBe('on');
    expect(api.subscribe).toHaveBeenCalledTimes(2);
    expect(console.error).not.toHaveBeenCalled();
  });

  it('believes the server list when no answer comes at all, and knows the device afterwards', async () => {
    const { push, api, rows } = storing(99);
    expect((await timed(() => push.enable())).value).toBe('on');
    expect(api.subscribe).toHaveBeenCalledTimes(TRIES);
    vi.useRealTimers();
    expect(await push.state()).toBe('on');
    rows.delete('mine');
    expect(await push.state()).toBe('off');
  });

  it('finds on Try again the device an earlier try stored', async () => {
    const { push, api, rows } = storing(99, false);
    // The list answers the first time, before the device is there, and then no more.
    vi.mocked(api.list).mockResolvedValueOnce([{ id: 'another' }]);
    expect((await timed(() => push.enable())).error).toMatchObject({ code: 'no_answer:TypeError' });
    vi.useRealTimers();
    vi.mocked(api.list).mockImplementation(() => Promise.resolve([...rows].map((id) => ({ id }))));
    expect((await timed(() => push.enable())).value).toBe('on');
  });

  it('takes the late answer of an earlier try', async () => {
    const { push, api } = setup({ permission: 'granted' });
    vi.mocked(api.subscribe).mockImplementationOnce(() => new Promise((r) => setTimeout(() => r({ id: 'd1' }), TRY_MS + 3000))).mockImplementation(() => new Promise(() => undefined));
    expect((await timed(() => push.enable())).value).toBe('on');
  });

  it('is not on when another device is all the server lists', async () => {
    const { push, api } = setup({ permission: 'granted' });
    vi.mocked(api.subscribe).mockRejectedValue(new TypeError('Load failed'));
    vi.mocked(api.list).mockResolvedValue([{ id: 'another' }]);
    const { error } = await timed(() => push.enable());
    expect(error).toMatchObject({ title: 'Notifications are not on yet.', message: 'Check your internet, then try again.' });
  });

  it('ends in about a minute when nothing answers', async () => {
    const { push, api } = setup({ permission: 'granted' });
    const never = () => new Promise<never>(() => undefined);
    vi.mocked(api.subscribe).mockImplementation(never);
    vi.mocked(api.list).mockImplementation(never);
    const end = await timed(() => push.enable());
    expect(end.error).toBeInstanceOf(PushFailed);
    expect(end.took + READY_MS).toBeLessThanOrEqual(75_000);
  });

  it('says a real refusal at once, with a code that holds no address, key or text of the error', async () => {
    const { push, api, made } = setup({ permission: 'granted' });
    vi.mocked(api.subscribe).mockRejectedValue(new PushError(`secret ${made.endpoint}`, 'validation_failed'));
    await expect(push.enable()).rejects.toMatchObject({ code: 'refused:validation_failed', title: 'Notifications are not on yet.' });
    expect(api.subscribe).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledWith('Notifications not turned on', 'refused:validation_failed');
  });

  it('uses the subscription the phone made although it said that it failed, and says so when it made none', async () => {
    const works = setup({ permission: 'granted' });
    const make = works.subscribe.getMockImplementation()!;
    works.subscribe.mockImplementation((options) => make(options).then(() => Promise.reject(new DOMException('x', 'AbortError'))));
    expect(await works.push.enable()).toBe('on');
    const none = setup({ permission: 'granted' });
    none.subscribe.mockRejectedValue(new DOMException('https://push.example.test/made', 'AbortError'));
    await expect(none.push.enable()).rejects.toMatchObject({ code: 'phone:AbortError' });
  });

  it('never registers the device after a sign-out in the middle of it', async () => {
    const { push, api } = setup({ permission: 'granted' });
    vi.mocked(api.subscribe).mockRejectedValue(new TypeError('Load failed'));
    const end = timed(() => push.enable());
    await vi.advanceTimersByTimeAsync(AGAIN_MS / 2);
    void push.forget();
    expect((await end).value).toBe('off');
    expect(api.subscribe).toHaveBeenCalledTimes(1);
  });
});

describe('the question comes first in the tap (issue #1779)', () => {
  it('is asked before anything is awaited and before any request', async () => {
    const { push, api, requestPermission } = setup();
    requestPermission.mockImplementation(() => {
      expect(api.config).not.toHaveBeenCalled();
      expect(api.list).not.toHaveBeenCalled();
      return Promise.resolve('denied');
    });
    const work = push.enable();
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(await work).toBe('blocked');
  });

  it('goes by what the browser holds when the answer itself is lost', async () => {
    vi.useFakeTimers();
    const { push, env, requestPermission } = setup();
    let now: NotificationPermission = 'default';
    env.permission = () => now;
    requestPermission.mockImplementation(() => {
      now = 'granted';
      return new Promise(() => undefined);
    });
    const work = push.enable();
    await vi.advanceTimersByTimeAsync(QUESTION_MS + 10);
    expect(await work).toBe('on');
  });
});

describe('the worker of the page', () => {
  /** A phone whose worker is active `afterMs` from now; without a time it has no worker at all. */
  function worker(afterMs?: number) {
    vi.useFakeTimers();
    const from = Date.now();
    const registration = { get active() { return Date.now() - from >= (afterMs ?? Infinity) ? {} : null; }, pushManager: {} };
    const ready = new Promise((resolve) => afterMs !== undefined && setTimeout(() => resolve(registration), afterMs));
    vi.stubGlobal('navigator', { serviceWorker: { ready, getRegistration: () => Promise.resolve(afterMs === undefined ? undefined : registration) } });
  }
  async function took(limitMs?: number) {
    const from = Date.now();
    let end: { found: boolean; ms: number } | undefined;
    void browserEnv().registration(limitMs).then((r) => (end = { found: r !== null, ms: Date.now() - from }));
    for (let i = 0; i < 700 && !end; i++) await vi.advanceTimersByTimeAsync(50);
    return end!;
  }

  it('is waited for by a tap when it is ready only after 5 seconds', async () => {
    worker(5000);
    expect(await took(READY_MS)).toMatchObject({ found: true });
  });

  it('holds a sign-out 2 seconds at most, and not at all when there is none', async () => {
    worker(5000);
    const slow = await took();
    expect(slow).toMatchObject({ found: false });
    expect(slow.ms).toBeLessThanOrEqual(LOOK_MS + 50);
    worker();
    expect((await took()).ms).toBeLessThanOrEqual(50);
  });

  it('that never comes ends a tap in seconds', async () => {
    worker();
    const none = await took(READY_MS);
    expect(none.found).toBe(false);
    expect(none.ms).toBeLessThanOrEqual(3500);
  });

  it('is given the long wait by a tap, and the short one by everything else', async () => {
    const { push, env } = setup({ permission: 'granted' });
    const asked = vi.spyOn(env, 'registration');
    await push.enable();
    expect(asked.mock.calls[0]?.[0]).toBeGreaterThan(20_000);
    asked.mockClear();
    await push.forget();
    expect(asked).toHaveBeenCalledWith();
  });
});

describe('the words', () => {
  it('are short, plain sentences with no dash', () => {
    for (const step of ['question', 'no_answer', 'refused', 'worker', 'phone', 'off'] as const) {
      const failed = new PushFailed(step);
      for (const line of [failed.title, failed.message, blockedHelp(true), blockedHelp(false)]) {
        expect(line.length).toBeLessThanOrEqual(90);
        expect(line).toMatch(/^[A-Z][^.]*\.$/);
        expect(line).not.toMatch(/[-\u2013\u2014]/);
      }
    }
  });
});

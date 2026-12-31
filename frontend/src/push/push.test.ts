import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type PushApi, PushError } from '../api/push';
import { AGAIN_MS, LISTED_MS, LOOK_MS, PushFailed, QUESTION_MS, READY_MS, TRIES, TRY_MS, type PushEnv, type PushSubscriptionLike, blockedHelp, browserEnv, createPush, keyBytes } from './push';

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

/** What the device keeps between two openings of the app. */
let kept: Map<string, string>;
beforeEach(async () => {
  kept = new Map();
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k) });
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
    expect(api.subscribe).toHaveBeenCalledWith({ endpoint: 'https://push.example.test/made', keys: { p256dh: 'test-p256dh-value', auth: 'test-auth-value' } }, true);
  });

  it('does not ask again when permission is already granted, and reuses the subscription it has', async () => {
    const existing = subscription('https://push.example.test/existing');
    const { push, requestPermission, subscribe, api } = setup({ permission: 'granted', existing });
    expect(await push.enable()).toBe('on');
    expect(requestPermission).not.toHaveBeenCalled();
    expect(subscribe).not.toHaveBeenCalled();
    expect(api.subscribe).toHaveBeenCalledWith(expect.objectContaining({ endpoint: 'https://push.example.test/existing' }), true);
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
    for (const step of ['question', 'no_answer', 'refused', 'worker', 'phone'] as const) {
      const failed = new PushFailed(step);
      expect(failed.message).not.toContain('phone');
      for (const line of [failed.title, new PushFailed(step, null, 'off').title, new PushFailed(step, null, 'remove').title, failed.message, blockedHelp(true), blockedHelp(false)]) {
        expect(line.length).toBeLessThanOrEqual(90);
        expect(line).toMatch(/^[A-Z][^.]*\.$/);
        expect(line).not.toMatch(/[-\u2013\u2014]/);
      }
    }
  });
});

describe('off and removed hold (issue #1782)', () => {
  /** The PushError of the app that is open: each opening loads the code anew. */
  let Refusal = PushError;
  const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
  const LOST = () => Promise.reject(new TypeError('Load failed'));

  /** One device on for one person: a browser and a server that both keep what they are told, so the app can be opened again. */
  function phone(over: { drops?: boolean } = {}) {
    /** The addresses the server keeps off until a tap (issue #1792). */
    const staysOff = new Set<string>();
    const rows = new Map([['mine', 'https://push.example.test/one'], ['laptop', 'https://push.example.test/two']]);
    let held: PushSubscriptionLike | null = null;
    const hold = (endpoint: string) => {
      const made = subscription(endpoint);
      made.unsubscribe = () => {
        if (over.drops === false) return Promise.reject(new DOMException('x', 'NetworkError'));
        held = null;
        return Promise.resolve(true);
      };
      held = made;
      return made;
    };
    hold('https://push.example.test/one');
    let made = 0;
    const env: PushEnv = {
      supported: () => true,
      permission: () => 'granted',
      requestPermission: () => Promise.resolve('granted'),
      registration: () => Promise.resolve({ pushManager: { getSubscription: () => Promise.resolve(held), subscribe: () => Promise.resolve(hold(`https://push.example.test/new${++made}`)) } }),
    };
    const api = {
      config: vi.fn(() => Promise.resolve({ enabled: true, publicKey: KEY })),
      list: vi.fn<PushApi['list']>(() => Promise.resolve([...rows.keys()].map((id) => ({ id })))),
      subscribe: vi.fn<PushApi['subscribe']>((sent, tapped) => {
        if (tapped) staysOff.delete(sent.endpoint);
        if (staysOff.has(sent.endpoint)) return Promise.reject(new Refusal('Notifications were stopped on this device.', 'push_device_off'));
        const id = [...rows].find(([, endpoint]) => endpoint === sent.endpoint)?.[0] ?? `row${rows.size + 1}`;
        rows.set(id, sent.endpoint);
        return Promise.resolve({ id });
      }),
      unsubscribe: vi.fn<PushApi['unsubscribe']>((endpoint) => {
        for (const [id, one] of rows) if (one === endpoint) rows.delete(id);
        return Promise.resolve();
      }),
      remove: vi.fn<PushApi['remove']>((id) => (rows.delete(id) ? Promise.resolve() : Promise.reject(new Refusal('The resource does not exist.', 'not_found')))),
    };
    /** Opens the app: nothing is left of the last time but what the browser and the device's storage hold. */
    const open = async () => {
      vi.resetModules();
      const fresh = await import('./push');
      Refusal = (await import('../api/push')).PushError;
      const push = fresh.createPush(env, api);
      await push.sync();
      return push;
    };
    const works = { ...api, unsubscribe: api.unsubscribe.getMockImplementation()! };
    /** Removed from another device, or everything of the person signed out. */
    const stop = () => {
      for (const [id, endpoint] of rows) if (rows.delete(id)) staysOff.add(endpoint);
    };
    return { rows, api, env, works, open, stop, hold, held: () => held };
  }
  /** Runs `work` with the clock moved on to its end. */
  async function ended<T>(work: Promise<T>): Promise<{ value?: T; error?: unknown }> {
    let end: { value?: T; error?: unknown } | undefined;
    work.then((value) => (end = { value }), (error: unknown) => (end = { error }));
    for (let i = 0; i < 1500 && !end; i++) await vi.advanceTimersByTimeAsync(100);
    if (!end) throw new Error('never ended');
    return end;
  }
  beforeEach(() => vi.useFakeTimers());

  it('is off when the server removed the device and every answer was lost, and stays off when the app opens again', async () => {
    const { open, api, rows, held } = phone();
    const push = await open();
    expect(await push.state()).toBe('on');
    const does = api.unsubscribe.getMockImplementation()!;
    api.unsubscribe.mockImplementation((what) => does(what).then(LOST));
    expect(await ended(push.disable())).toEqual({ value: 'off' });
    expect(await push.state()).toBe('off');
    expect(held()).toBeNull();
    api.subscribe.mockClear();
    expect(await (await open()).state()).toBe('off');
    expect(api.subscribe).not.toHaveBeenCalled();
    expect([...rows.keys()]).toEqual(['laptop']);
  });

  it('is off with no internet at all, and the next open tells the server', async () => {
    const { open, api, works, rows } = phone();
    const push = await open();
    api.unsubscribe.mockImplementation(LOST);
    expect(await ended(push.disable())).toEqual({ value: 'off' });
    expect(rows.has('mine')).toBe(true);
    api.unsubscribe.mockImplementation(works.unsubscribe);
    expect(await (await open()).state()).toBe('off');
    expect(rows.has('mine')).toBe(false);
    // Done once: the open after that has nothing left to tell.
    api.unsubscribe.mockClear();
    await open();
    expect(api.unsubscribe).not.toHaveBeenCalled();
    expect([...kept.keys()]).toEqual(['bms.push.endings']);
  });

  it('holds when the browser would not let go of its subscription', async () => {
    const { open, api, rows, held } = phone({ drops: false });
    expect(await ended((await open()).disable())).toEqual({ value: 'off' });
    expect(held()).not.toBeNull();
    api.subscribe.mockClear();
    expect(await (await open()).state()).toBe('off');
    expect(api.subscribe).not.toHaveBeenCalled();
    expect(rows.has('mine')).toBe(false);
  });

  it('says that it is not off only when the browser kept it and the server still has it, with the cause', async () => {
    const { open, api } = phone({ drops: false });
    const push = await open();
    api.unsubscribe.mockImplementation(LOST);
    const { error } = await ended(push.disable());
    expect(error).toMatchObject({ title: 'Notifications are not off yet.', message: 'Check your internet, then try again.', code: 'off:no_answer:TypeError' });
    expect(console.error).toHaveBeenCalledWith('Notifications not turned off', 'off:no_answer:TypeError');
    expect(await push.state()).toBe('on');
    // A refusal is not the internet.
    api.unsubscribe.mockImplementation(() => Promise.reject(new Refusal('x', 'internal_error')));
    expect((await ended(push.disable())).error).toMatchObject({ code: 'off:refused:internal_error', message: 'Try again, and tell us in Send feedback if it goes on.' });
  });

  it('can be turned on again after it was turned off, and is on at the next open', async () => {
    const { open, api, works } = phone();
    const push = await open();
    api.unsubscribe.mockImplementation(LOST);
    await ended(push.disable());
    api.unsubscribe.mockImplementation(works.unsubscribe);
    expect(await ended(push.enable())).toEqual({ value: 'on' });
    // The address of before is not left behind in the list.
    expect(api.unsubscribe).toHaveBeenLastCalledWith('https://push.example.test/one');
    expect(await (await open()).state()).toBe('on');
  });

  it('removes this device for good, and no other', async () => {
    const { open, api, rows, held } = phone();
    await ended((await open()).remove('mine'));
    expect(rows.has('mine')).toBe(false);
    expect(held()).toBeNull();
    api.subscribe.mockClear();
    const again = await open();
    expect(api.subscribe).not.toHaveBeenCalled();
    expect(await again.state()).toBe('off');
    expect([...rows.keys()]).toEqual(['laptop']);
  });

  it('removes another device and leaves this one on', async () => {
    const { open, rows } = phone();
    await ended((await open()).remove('laptop'));
    expect(await (await open()).state()).toBe('on');
    expect([...rows.keys()]).toEqual(['mine']);
  });

  it.each(['mine', 'laptop'])('has removed %s when the answers were lost', async (id) => {
    const { open, api, rows } = phone();
    const push = await open();
    const does = api.remove.getMockImplementation()!;
    api.remove.mockImplementationOnce((what) => does(what).then(LOST));
    expect(await ended(push.remove(id))).toEqual({ value: undefined });
    expect(rows.has(id)).toBe(false);
    // The second try hears that there is no such device: that is what was asked for.
    expect(api.remove).toHaveBeenCalledTimes(2);
  });

  it('says that a device is not removed when the server still has it', async () => {
    const { open, api } = phone();
    const push = await open();
    api.remove.mockImplementation(LOST);
    expect((await ended(push.remove('laptop'))).error).toMatchObject({ title: 'The device is not removed yet.', code: 'remove:no_answer:TypeError' });
  });

  it('finds out which device this is before it removes one, when the id is not kept here', async () => {
    const { open, api, held } = phone();
    api.subscribe.mockImplementationOnce(LOST);
    const push = await open();
    expect(kept.has('bms.push.device')).toBe(false);
    await ended(push.remove('mine'));
    expect(held()).toBeNull();
    expect(await (await open()).state()).toBe('off');
  });

  it('never says Off of a device that may be on: it asks once more, and then says that it could not check', async () => {
    const { open, api } = phone();
    api.subscribe.mockImplementationOnce(LOST);
    expect(await (await open()).state()).toBe('on');
    kept.clear();
    api.subscribe.mockImplementation(LOST);
    await expect((await open()).state()).rejects.toMatchObject({ code: 'no_answer:TypeError' });
    // With no device in the list there is no doubt.
    api.list.mockResolvedValue([]);
    expect(await (await open()).state()).toBe('off');
  });

  it('turned off while the browser still makes a subscription, it does not register it, now or at the next open', async () => {
    const { push, env, api, subscribe, made } = setup({ permission: 'granted', existing: subscription('https://push.example.test/stale', new Uint8Array([1, 2, 3])) });
    let held: PushSubscriptionLike | null = await (await env.registration())!.pushManager.getSubscription();
    held!.unsubscribe = () => Promise.resolve(((held = null), true));
    let give!: () => void;
    subscribe.mockImplementation(() => new Promise((r) => (give = () => r((held = made)))));
    env.registration = () => Promise.resolve({ pushManager: { getSubscription: () => Promise.resolve(held), subscribe } });
    made.unsubscribe = () => Promise.resolve(((held = null), true));
    const quiet = push.sync();
    await vi.advanceTimersByTimeAsync(0);
    expect(await ended(push.disable())).toEqual({ value: 'off' });
    give();
    await quiet;
    await push.sync();
    // Only the address of before was named to the server, to ask whether this device may be on, and it was ended.
    expect(vi.mocked(api.subscribe).mock.calls.map(([sent]) => sent.endpoint)).toEqual(['https://push.example.test/stale']);
    expect(api.unsubscribe).toHaveBeenCalledWith('https://push.example.test/stale');
    expect(held).toBeNull();
  });

  it('goes by what another window did since: an old note never turns off what was turned on there', async () => {
    const { open, api, works, held } = phone();
    const a = await open();
    api.unsubscribe.mockImplementation(LOST);
    await ended(a.disable());
    api.unsubscribe.mockImplementation(works.unsubscribe);
    // Another window has its own memory, and the same storage.
    const b = await open();
    expect(await ended(b.enable())).toEqual({ value: 'on' });
    await a.sync();
    expect(held()).not.toBeNull();
    expect(await b.state()).toBe('on');
  });

  it('stays off when another window ended the same turning off first', async () => {
    const { open, api, works } = phone();
    const a = await open();
    api.unsubscribe.mockImplementationOnce((address) => pause(3_000).then(() => works.unsubscribe(address)));
    const off = a.disable();
    await vi.advanceTimersByTimeAsync(1_000);
    await open();
    expect(await ended(off)).toEqual({ value: 'off' });
    expect(await a.state()).toBe('off');
  });

  it('can always be turned off where the server refuses to register, and then other devices can be removed', async () => {
    const { open, api, rows, held } = phone();
    api.subscribe.mockImplementation(() => Promise.reject(new Refusal('x', 'validation_failed')));
    const push = await open();
    expect((await ended(push.remove('laptop'))).error).toBeDefined();
    expect(await ended(push.disable())).toEqual({ value: 'off' });
    expect(held()).toBeNull();
    expect(await push.state()).toBe('off');
    await ended(push.remove('laptop'));
    expect(rows.has('laptop')).toBe(false);
  });

  it('does not name the internet as the cause when the server has notifications switched off', async () => {
    const { open, api } = phone();
    api.config.mockResolvedValue({ enabled: false, publicKey: KEY });
    const push = await open();
    expect((await ended(push.remove('laptop'))).error).toMatchObject({ code: 'remove:refused' });
  });

  it('removes nothing and never says Off while the server refuses to say which device this is', async () => {
    const { open, api, rows } = phone();
    api.subscribe.mockImplementation(() => Promise.reject(new Refusal('x', 'internal_error')));
    const push = await open();
    await expect(push.state()).rejects.toMatchObject({ code: 'refused:internal_error' });
    expect((await ended(push.remove('mine'))).error).toMatchObject({ code: 'remove:refused:internal_error', message: 'Try again, and tell us in Send feedback if it goes on.' });
    expect(rows.has('mine')).toBe(true);
  });

  it('is not off when no worker can say what the browser holds and the server gave no answer', async () => {
    const { open, api, env } = phone();
    const push = await open();
    env.registration = () => Promise.resolve(null);
    api.remove.mockImplementation(LOST);
    expect((await ended(push.disable())).error).toMatchObject({ code: 'off:no_answer:TypeError' });
  });

  it('is off when it was turned off while turning on was on its way', async () => {
    const { open, api } = phone();
    const push = await open();
    const does = api.subscribe.getMockImplementation()!;
    api.subscribe.mockImplementationOnce((sent) => pause(3_000).then(() => does(sent)));
    const on = push.enable();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await ended(push.disable())).toEqual({ value: 'off' });
    expect(await ended(on)).toEqual({ value: 'off' });
    expect(await push.state()).toBe('off');
  });

  it('keeps the new id when it was turned on again while turning off was on its way', async () => {
    const { open, api, works } = phone();
    const push = await open();
    api.unsubscribe.mockImplementationOnce((address) => pause(3_000).then(() => works.unsubscribe(address)));
    const off = push.disable();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await ended(push.enable())).toEqual({ value: 'on' });
    expect(await ended(off)).toEqual({ value: 'on' });
    expect(await push.state()).toBe('on');
  });

  it('gives a slow push service longer than 2 seconds when the key of the server changed', async () => {
    const { push, api, subscribe } = setup({ permission: 'granted', existing: subscription('https://push.example.test/stale', new Uint8Array([1, 2, 3])) });
    const make = subscribe.getMockImplementation()!;
    subscribe.mockImplementation((options) => new Promise((r) => setTimeout(r, 6_000)).then(() => make(options)));
    await ended(push.sync());
    expect(vi.mocked(api.subscribe).mock.calls.at(-1)?.[0].endpoint).toBe('https://push.example.test/made');
  });

  it('does not take a device turned on elsewhere for this one, hours after a try that failed', async () => {
    const { push, api } = setup({ permission: 'granted' });
    api.subscribe = vi.fn(LOST);
    api.list = vi.fn(() => Promise.resolve([{ id: 'another' }]));
    expect((await ended(push.enable())).error).toBeInstanceOf(PushFailed);
    await vi.advanceTimersByTimeAsync(LISTED_MS);
    api.list = vi.fn(() => Promise.resolve([{ id: 'another' }, { id: 'laptop' }]));
    expect((await ended(push.enable())).error).toBeInstanceOf(PushFailed);
  });

  it('stays off after it was removed elsewhere or signed out everywhere, at each open and also signed in again, until a tap here (issue #1792)', async () => {
    const { open, stop, rows } = phone();
    expect(await (await open()).state()).toBe('on');
    stop();
    for (let opened = 0; opened < 2; opened++) expect(await (await open()).state()).toBe('stopped');
    const push = await open();
    await push.forget();
    await push.sync();
    expect(await push.state()).toBe('stopped');
    expect(rows.size).toBe(0);
    // Said Not now to the card before: that ends too, so it is told at once when they stop again.
    localStorage.setItem('bms.push.ask', JSON.stringify({ notNow: 1, at: 5, done: true, stoppedAt: 7 }));
    expect(await ended(push.enable())).toEqual({ value: 'on' });
    expect(JSON.parse(localStorage.getItem('bms.push.ask') ?? '')).toEqual({ notNow: 1, at: 5, done: true, stoppedAt: 0 });
    expect(await push.state()).toBe('on');
    expect(await (await open()).state()).toBe('on');
  });

  it('is not asked which device it is before another is removed, when the server keeps it off (issue #1792)', async () => {
    const { open, stop, rows } = phone();
    stop();
    rows.set('laptop', 'https://push.example.test/two');
    const push = await open();
    expect(await ended(push.remove('laptop'))).toEqual({ value: undefined });
    expect(rows.size).toBe(0);
    expect(await push.state()).toBe('stopped');
  });

  it('stays off when the key of the server changed, which gives the device another address (issue #1792)', async () => {
    const { open, stop, hold, held, rows } = phone();
    stop();
    hold('https://push.example.test/one').options = { applicationServerKey: new Uint8Array([1, 2, 3]).buffer };
    expect(await (await open()).state()).toBe('stopped');
    expect(held()?.endpoint).toBe('https://push.example.test/one');
    expect(rows.size).toBe(0);
  });

  it('knows that it was turned on in another window since (issue #1792)', async () => {
    const { open, stop } = phone();
    stop();
    const a = await open();
    const b = await open();
    expect(await a.state()).toBe('stopped');
    expect(await ended(b.enable())).toEqual({ value: 'on' });
    expect(await a.state()).toBe('on');
  });

  it('hears an off tapped in another window while the browser still subscribes under a new key (issue #1792)', async () => {
    const { open, api, env, hold, held } = phone();
    const a = await open();
    const b = await open();
    hold('https://push.example.test/one').options = { applicationServerKey: new Uint8Array([1, 2, 3]).buffer };
    const { pushManager } = (await env.registration())!;
    env.registration = () => Promise.resolve({ pushManager: { ...pushManager, subscribe: (options) => pause(6_000).then(() => pushManager.subscribe(options)) } });
    const quiet = a.sync();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await ended(b.disable())).toEqual({ value: 'off' });
    await ended(quiet);
    expect(api.subscribe.mock.calls.map(([sent]) => sent.endpoint)).not.toContain('https://push.example.test/new1');
    // The subscription the browser made after the off goes at the next open.
    expect(await (await open()).state()).toBe('off');
    expect(held()).toBeNull();
  });

  it('says a refusal as a refusal when the settings or the list could not be read (issue #1792)', async () => {
    const { open, api } = phone();
    const push = await open();
    api.list.mockImplementation(() => Promise.reject(new Refusal('x', 'internal_error')));
    await expect(push.state()).rejects.toMatchObject({ code: 'refused:internal_error', message: 'Try again, and tell us in Send feedback if it goes on.' });
    api.config.mockImplementation(LOST);
    await expect(push.state()).rejects.toMatchObject({ message: 'Check your internet, then try again.' });
  });
});

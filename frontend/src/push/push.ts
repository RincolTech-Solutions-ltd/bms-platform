import { type PushApi, PushError, pushApi } from '../api/push';

// Notifications on this device (ADR-050). The page asks for permission only when a person taps the switch, never on page load: a
// permission prompt nobody asked for is refused by habit, and on a phone a refusal is hard to undo. Everything that touches the
// browser goes through a small environment object, so the rules here are tested without a browser.

/** What the switch shows. `unsupported`: this browser cannot (an iPhone before the app is on its home screen). */
export type PushState = 'unsupported' | 'not_offered' | 'blocked' | 'off' | 'on';

export interface PushSubscriptionLike {
  endpoint: string;
  options?: { applicationServerKey?: ArrayBuffer | null };
  toJSON(): { endpoint?: string; keys?: Record<string, string> };
  unsubscribe(): Promise<boolean>;
}

export interface PushRegistrationLike {
  pushManager: {
    getSubscription(): Promise<PushSubscriptionLike | null>;
    subscribe(options: { userVisibleOnly: boolean; applicationServerKey: Uint8Array }): Promise<PushSubscriptionLike>;
  };
}

export interface PushEnv {
  /** True when this browser has service workers, push and notifications. */
  supported(): boolean;
  permission(): NotificationPermission;
  requestPermission(): Promise<NotificationPermission>;
  /**
   * The page's service worker registration once a worker is active, or null when there is none in `limitMs`. Without a limit it is the
   * short one of sign-out, LOOK_MS. A first open is still installing its worker, so a tap gives a longer one (issue #1779).
   */
  registration(limitMs?: number): Promise<PushRegistrationLike | null>;
}

/** The longest that looking, syncing and signing out wait for the worker. */
export const LOOK_MS = 2_000;
const LOOK_EVERY_MS = 200;
/** How long a tap waits for a worker to be registered at all. */
const NO_WORKER_MS = 3_000;
// The bounds of a tap (issue #1779). A person may look at their phone's question for a minute. After the answer, getting ready (the
// server's key, a worker still installing on a first open, the phone's own subscription) has 30 seconds, telling the server three
// tries of 8, and the last look at its list the 6 of every read: about a minute at the very worst, and a second or two as a rule.
export const QUESTION_MS = 60_000;
export const READY_MS = 30_000;
export const TRY_MS = 8_000;
export const TRIES = 3;
export const AGAIN_MS = 1_000;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** `work`, or an error named Late once `ms` have passed. The work itself goes on. */
async function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('late'), { name: 'Late' })), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Where turning on stopped: the phone's question, our server (no answer, or it refused), the app's worker, or the phone itself. */
export type PushStep = 'question' | 'no_answer' | 'refused' | 'worker' | 'phone' | 'off';

const HELP: Record<PushStep, string> = {
  question: 'Your phone asked a question that got no answer, so try again.',
  no_answer: 'Check your internet, then try again.',
  refused: 'Try again, and tell us in Send feedback if it goes on.',
  worker: 'BMS is still getting ready, so wait a moment and try again.',
  phone: 'Close BMS, open it again, then try again.',
  off: 'Check your internet, then try again.',
};

/**
 * A change to notifications that did not go through: `title` says what is so now, the message what to do. `code` is the step and the
 * kind of error and nothing else: never the device's address, a key, or an error's own text, which may hold them.
 */
export class PushFailed extends Error {
  readonly title: string;
  readonly code: string;
  constructor(step: PushStep, cause?: unknown) {
    super(HELP[step]);
    this.name = 'PushFailed';
    this.title = step === 'off' ? 'Notifications are not off yet.' : 'Notifications are not on yet.';
    const kind = cause instanceof PushError ? cause.code : cause instanceof Error ? cause.name : undefined;
    this.code = kind && /^[A-Za-z_]{1,40}$/.test(kind) ? `${step}:${kind}` : step;
  }
}

/** What to do when notifications are blocked. An iPhone asks once only, and then its Settings are the one way back. */
export const blockedHelp = (ios: boolean) =>
  ios ? 'Open Settings, tap Notifications, find this app, then allow them.' : 'Allow notifications for this site in the browser settings.';

// Which of the person's devices this one is. The server's list never says an address, so the id it gave when this device was stored is
// kept here: on means that id is in the list of the person signed in now (an id stays when a device moves to the next person).
const DEVICE_KEY = 'bms.push.device';
let deviceId: string | null = null;
/** The ids in the list before a try that got no answer: a later look still finds the one that try added. */
let listedBefore: Set<string> | null = null;
/** Counts sign-outs, so a tap that is still trying never registers the device for the next person. */
let signOuts = 0;
/** The quiet registering that runs as the staff area opens: what is shown waits for it. */
let syncing: Promise<void> | null = null;

function knownId(): string | null {
  try {
    return localStorage.getItem(DEVICE_KEY) ?? deviceId;
  } catch {
    return deviceId;
  }
}

function keepId(id: string | null): void {
  deviceId = id;
  listedBefore = null;
  try {
    if (id) localStorage.setItem(DEVICE_KEY, id);
    else localStorage.removeItem(DEVICE_KEY);
  } catch {
    // Private mode: known until the page closes, and the next open registers the device again.
  }
}

/** The error of a request that got no answer of our server, so whether it was done is not known. */
const unanswered = (e: unknown) => !(e instanceof PushError) || e.code === 'app_updating';

/** Sends what is safe to repeat until it is answered, TRIES times. A late answer to an earlier try counts too. */
async function answerTo<T>(send: () => Promise<T>, goOn: () => boolean = () => true): Promise<T> {
  let hear!: (answer: T) => void;
  const heard = new Promise<T>((resolve) => {
    hear = resolve;
  });
  for (let tries = 1; ; tries++) {
    try {
      const sent = send();
      sent.then(hear, () => undefined);
      return await within(Promise.race([sent, heard]), TRY_MS);
    } catch (e) {
      if (!unanswered(e)) throw new PushFailed('refused', e);
      if (tries === TRIES) throw new PushFailed('no_answer', e);
      await pause(AGAIN_MS);
      if (!goOn()) throw new PushFailed('no_answer', e);
    }
  }
}

export function browserEnv(): PushEnv {
  return {
    supported: () =>
      typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window,
    permission: () => Notification.permission,
    requestPermission: () => Notification.requestPermission(),
    // Looked at and not `serviceWorker.ready`, which never resolves without a registered worker (dev server, a blocked worker).
    registration: (limitMs = LOOK_MS) => {
      let over = false;
      const look = async () => {
        const began = Date.now();
        while (!over) {
          const found = await navigator.serviceWorker.getRegistration();
          if (found?.active) return found as unknown as PushRegistrationLike;
          // None at all: a tap waits a moment for the app to register it, everything else goes on at once.
          if (!found && (limitMs <= LOOK_MS || Date.now() - began >= NO_WORKER_MS)) return null;
          await pause(LOOK_EVERY_MS);
        }
        return null;
      };
      return Promise.race([look(), pause(limitMs).then(() => null)]).finally(() => {
        over = true;
      });
    },
  };
}

/** The server's key is unpadded base64url; the browser wants its bytes. */
export function keyBytes(text: string): Uint8Array {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(text.length / 4) * 4, '=');
  const raw = atob(padded);
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

function sameKey(existing: ArrayBuffer | null | undefined, wanted: Uint8Array): boolean {
  if (!existing) return true;
  const bytes = new Uint8Array(existing);
  return bytes.length === wanted.length && bytes.every((b, i) => b === wanted[i]);
}

function body(subscription: PushSubscriptionLike) {
  const json = subscription.toJSON();
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  if (!json.endpoint || !p256dh || !auth) throw new Error('This browser gave an incomplete subscription.');
  return { endpoint: json.endpoint, keys: { p256dh, auth } };
}

/**
 * The device's subscription under the server's current key. A subscription made under another key (the server's keys were
 * changed) can never be delivered to, so it is dropped and made again; that needs no new permission once it is granted.
 */
async function currentSubscription(env: PushEnv, publicKey: string, left: () => number = () => LOOK_MS): Promise<PushSubscriptionLike> {
  const registration = await env.registration(left());
  if (!registration) throw new PushFailed('worker');
  const manager = registration.pushManager;
  const wanted = keyBytes(publicKey);
  try {
    let subscription = await within(manager.getSubscription(), left());
    if (subscription && !sameKey(subscription.options?.applicationServerKey, wanted)) {
      await within(subscription.unsubscribe(), left());
      subscription = null;
    }
    if (subscription) return subscription;
    // A new subscription is a new device to the server: the id kept is not this one's.
    keepId(null);
    return await within(manager.subscribe({ userVisibleOnly: true, applicationServerKey: wanted }), left());
  } catch (e) {
    // It may have made the subscription and still say that it failed: what it holds now counts.
    const made = await within(manager.getSubscription(), LOOK_MS).catch(() => null);
    if (made && sameKey(made.options?.applicationServerKey, wanted)) return made;
    throw new PushFailed('phone', e);
  }
}

const idsOf = (devices: { id?: string }[]) => new Set(devices.flatMap((device) => device.id ?? []));

/** Asks the person, at once. What the browser holds afterwards counts more than its answer, which a phone can lose. */
async function question(env: PushEnv): Promise<NotificationPermission> {
  let lost: unknown;
  const answer = await within(env.requestPermission(), QUESTION_MS).catch((e: unknown) => {
    lost = e;
    return null;
  });
  const now = env.permission();
  if (now !== 'default') return now;
  if (answer === null) throw new PushFailed('question', lost);
  return answer;
}

export function createPush(env: PushEnv = browserEnv(), api: PushApi = pushApi) {
  /** After the answer: the server's key, this device's subscription, and the server told, all of it safe to do again. */
  async function register(stillHere: () => boolean): Promise<PushState> {
    const until = Date.now() + READY_MS;
    const left = () => Math.max(1_000, until - Date.now());
    const listed = api.list().then(idsOf, () => null);
    const config = await answerTo(() => api.config());
    if (!config.enabled || !config.publicKey) return 'not_offered';
    const subscription = await currentSubscription(env, config.publicKey, left);
    const before = listedBefore ?? (await within(listed, TRY_MS).catch(() => null));
    if (!stillHere()) return 'off';
    try {
      const device = await answerTo(() => api.subscribe(body(subscription)), stillHere);
      if (stillHere()) keepId(device.id ?? null);
      return 'on';
    } catch (e) {
      if (!stillHere()) return 'off';
      // Not a failure yet: a try whose answer was lost may have stored the device, also when a later one was refused.
      const now = await within(api.list(), TRY_MS).then(idsOf, () => null);
      const id = knownId();
      const mine = now && (id && now.has(id) ? id : before && [...now].find((one) => !before.has(one)));
      if (mine) {
        keepId(mine);
        return 'on';
      }
      listedBefore = before;
      throw e;
    }
  }

  const push = {
    /** What the switch shows now. Never asks for anything. */
    async state(): Promise<PushState> {
      if (!env.supported()) return 'unsupported';
      const config = await api.config();
      if (!config.enabled) return 'not_offered';
      if (env.permission() === 'denied') return 'blocked';
      if (env.permission() !== 'granted') return 'off';
      const subscription = await (await env.registration())?.pushManager.getSubscription();
      if (!subscription) return 'off';
      // The browser's own word is not enough: on is when the server has this device for the person signed in (issue #1779).
      await syncing;
      const id = knownId();
      return id && (await api.list()).some((device) => device.id === id) ? 'on' : 'off';
    },

    /**
     * The tap on the switch and on the card. The browser's question is asked first, before anything is awaited, so it stays inside the
     * tap that a browser requires (Safari drops a request made after a network wait). Then the device subscribes and the server is
     * told. Throws PushFailed, and only after the server's own list did not have the device either.
     */
    async enable(): Promise<PushState> {
      if (!env.supported()) return 'unsupported';
      const from = signOuts;
      try {
        const permission = env.permission() === 'default' ? await question(env) : env.permission();
        if (permission === 'denied') return 'blocked';
        if (permission !== 'granted') return 'off';
        return await register(() => signOuts === from);
      } catch (e) {
        if (env.permission() === 'denied') return 'blocked';
        const failed = e instanceof PushFailed ? e : new PushFailed('phone', e);
        console.error('Notifications not turned on', failed.code);
        throw failed;
      }
    },

    /** The switch off: the server forgets the device, then the browser drops the subscription. */
    async disable(): Promise<PushState> {
      if (!env.supported()) return 'unsupported';
      const subscription = await (await env.registration())?.pushManager.getSubscription();
      if (subscription) {
        try {
          await answerTo(() => api.unsubscribe(subscription.endpoint));
        } catch (e) {
          throw new PushFailed('off', e);
        }
        keepId(null);
        await subscription.unsubscribe();
      }
      return 'off';
    },

    /**
     * Run each time the staff area opens: a device that already has permission and a subscription is registered again under the
     * person now signed in (this is what moves a shared device to the next person, and what restores it after a sign-out). Quiet:
     * it never asks for permission and never shows an error.
     */
    async sync(): Promise<void> {
      const run = (async () => {
        try {
          if (!env.supported() || env.permission() !== 'granted') return;
          const config = await api.config();
          if (!config.enabled || !config.publicKey) return;
          const registration = await env.registration();
          if (!registration || !(await registration.pushManager.getSubscription())) return;
          const device = await api.subscribe(body(await currentSubscription(env, config.publicKey)));
          keepId(device.id ?? null);
        } catch {
          // Notifications are a convenience: a failure here is not worth the person's attention.
        }
      })();
      syncing = run;
      await run;
      if (syncing === run) syncing = null;
    },

    /** On sign-out: this device stops receiving this person's notifications. The browser keeps its subscription. */
    async forget(): Promise<void> {
      signOuts++;
      try {
        if (!env.supported()) return;
        const subscription = await (await env.registration())?.pushManager.getSubscription();
        keepId(null);
        if (subscription) await api.unsubscribe(subscription.endpoint);
      } catch {
        // Signing out must never wait on, or fail because of, a notification.
      }
    },
  };
  return push;
}

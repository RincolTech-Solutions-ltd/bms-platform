import { type PushApi, PushError, pushApi } from '../api/push';
import { forgetStoppedNotNow } from './turn-on';

// Notifications on this device (ADR-050). The page asks for permission only when a person taps the switch, never on page load: a
// permission prompt nobody asked for is refused by habit, and on a phone a refusal is hard to undo. Everything that touches the
// browser goes through a small environment object, so the rules here are tested without a browser.

/**
 * What the switch shows. `unsupported`: this browser cannot (an iPhone before the app is on its home screen). `stopped`: off, because the
 * device was removed or its person signed out everywhere, and it stays so until a tap here (issue #1792).
 */
export type PushState = 'unsupported' | 'not_offered' | 'blocked' | 'off' | 'stopped' | 'on';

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

/** Where a change stopped: the browser's question, our server (no answer, or it refused), the app's worker, or the browser itself. */
export type PushStep = 'question' | 'no_answer' | 'refused' | 'worker' | 'phone';
/** What the person wanted: this device on or off, or one of their devices removed. */
export type PushAim = 'on' | 'off' | 'remove';

const HELP: Record<PushStep, string> = {
  question: 'This device asked a question that got no answer, so try again.',
  no_answer: 'Check your internet, then try again.',
  refused: 'Try again, and tell us in Send feedback if it goes on.',
  worker: 'BMS is still getting ready, so wait a moment and try again.',
  phone: 'Close BMS, open it again, then try again.',
};
const TITLE: Record<PushAim, string> = {
  on: 'Notifications are not on yet.',
  off: 'Notifications are not off yet.',
  remove: 'The device is not removed yet.',
};

/**
 * A change to notifications that did not go through: `title` says what is so now, the message what to do. `code` is the step and the
 * kind of error, after `off:` or `remove:` when that was the aim, and nothing else: never the device's address, a key, or an error's own text, which may hold them.
 */
export class PushFailed extends Error {
  readonly title: string;
  readonly code: string;
  /** The kind of error alone, since the error itself may hold an address. */
  readonly kind: string | undefined;
  constructor(readonly step: PushStep, cause?: unknown, aim: PushAim = 'on') {
    super(HELP[step]);
    this.name = 'PushFailed';
    this.title = TITLE[aim];
    const kind = cause instanceof PushFailed ? cause.kind : cause instanceof PushError ? cause.code : cause instanceof Error ? cause.name : undefined;
    this.kind = kind && /^[A-Za-z_]{1,40}$/.test(kind) ? kind : undefined;
    this.code = [aim === 'on' ? null : aim, step, this.kind].filter(Boolean).join(':');
  }
}

/** What to do when notifications are blocked. An iPhone asks once only, and then its Settings are the one way back. */
export const blockedHelp = (ios: boolean) =>
  ios ? 'Open Settings, tap Notifications, find this app, then allow them.' : 'Allow notifications for this site in the browser settings.';

// Which of the person's devices this one is. The server's list never says an address, so the id it gave when this device was stored is
// kept here: on means that id is in the list of the person signed in now (an id stays when a device moves to the next person).
const DEVICE_KEY = 'bms.push.device';
/** In the page's memory only where the storage cannot keep it, as for the note of a turning off: another window may end it. */
let deviceId: string | null = null;
/** The ids in the list before a try that got no answer, and until when a Try again may still use them to find the one that try added. */
let listedBefore: { ids: Set<string>; until: number } | null = null;
/** After this a device in the list may be another one of the same person, turned on since. */
export const LISTED_MS = 5 * 60_000;
// Counts sign-outs and turnings off, so nothing that is still trying registers the device after one, and says whether the last tap here
// was off: a subscription that a slow browser still makes after it is not to be registered at the next open. `7:off` in the storage, so a
// window hears the off that was tapped in another (issue #1792).
const ENDINGS_KEY = 'bms.push.endings';
/** The same, only while the storage cannot keep it. */
let endingsHere: string | null = null;

function endings(): { count: number; off: boolean } {
  let text = endingsHere;
  try {
    text ??= localStorage.getItem(ENDINGS_KEY);
  } catch {
    // Private mode: nothing was kept.
  }
  const [count, last] = (text ?? '').split(':');
  return { count: Number(count) || 0, off: last === 'off' };
}

function keepEndings(count: number, off: boolean): void {
  const text = `${count}:${off ? 'off' : 'on'}`;
  endingsHere = null;
  try {
    localStorage.setItem(ENDINGS_KEY, text);
  } catch {
    endingsHere = text;
  }
}

/** The server said that this device stays off until a tap (issue #1792). It says so again each time the app opens. */
let stopped = false;
/** The quiet registering that runs as the staff area opens: what is shown waits for it. */
let syncing: Promise<void> | null = null;
/** Why that registering did not go through: this device may then be on although its id is not known here. */
let unsure: PushFailed | null = null;

// Turned off or removed here (issue #1782): written at the tap, before anything can fail, and gone when both the browser and the server
// have let go of the device. While it is there the staff area ends that work as it opens, and registers nothing. The value is the
// address the server still has to forget, or empty when the browser held none; the browser has dropped that address, so it is dead.
const OFF_KEY = 'bms.push.off';
/** The note of a page that cannot write to the storage, and only then: another window must be able to end it. */
let offHere: string | null = null;

function offNote(): string | null {
  try {
    return localStorage.getItem(OFF_KEY) ?? offHere;
  } catch {
    return offHere;
  }
}

function noteOff(address: string | null): void {
  offHere = null;
  try {
    if (address === null) localStorage.removeItem(OFF_KEY);
    else localStorage.setItem(OFF_KEY, address);
  } catch {
    offHere = address;
    // Private mode: the browser drops its subscription first, so the next open has nothing to register.
  }
}

function knownId(): string | null {
  try {
    return localStorage.getItem(DEVICE_KEY) ?? deviceId;
  } catch {
    return deviceId;
  }
}

function keepId(id: string | null): void {
  deviceId = null;
  listedBefore = null;
  try {
    if (id) localStorage.setItem(DEVICE_KEY, id);
    else localStorage.removeItem(DEVICE_KEY);
  } catch {
    deviceId = id;
    // Private mode: known until the page closes, and the next open registers the device again.
  }
}

/** The error of a request that got no answer of our server, so whether it was done is not known. */
const unanswered = (e: unknown) => !(e instanceof PushError) || e.code === 'app_updating';

/** A failure to look or to register quietly, with the step that says what to do about it. */
const asFailed = (e: unknown) => (e instanceof PushFailed ? e : new PushFailed(unanswered(e) ? 'no_answer' : 'refused', e));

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

/** The browser lets go of the subscription: from then on nothing arrives here, whatever the server holds. */
async function drop(registration: PushRegistrationLike, subscription: PushSubscriptionLike): Promise<boolean> {
  if (await within(subscription.unsubscribe(), TRY_MS).catch(() => false)) return true;
  return within(registration.pushManager.getSubscription(), LOOK_MS).then((held) => held === null, () => false);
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
  /** The server's list was read and has no such device. */
  const gone = (id: string) => within(api.list(), TRY_MS).then((devices) => !idsOf(devices).has(id), () => false);

  /** Removes the device with this id. One that is not there is what was asked for, as after an answer that was lost. */
  const removeRow = (id: string) =>
    api.remove(id).catch((e: unknown) => {
      if (!(e instanceof PushError && e.code === 'not_found')) throw e;
    });

  /**
   * This device off, for the switch and for Remove (`id` is its id then). The note comes first, then the browser lets go, then the server
   * is told. Without a subscription nothing arrives here, so it is off then, also with no answer: the next open tells the server. It is
   * a failure only when the browser kept the subscription and the server still has the device, or cannot be asked.
   */
  async function turnOff(id: string | null): Promise<PushState> {
    keepEndings(endings().count + 1, true);
    stopped = false;
    noteOff(offNote() ?? '');
    const registration = await env.registration(READY_MS);
    const subscription = registration ? await within(registration.pushManager.getSubscription(), LOOK_MS) : null;
    const address = subscription?.endpoint ?? offNote() ?? '';
    noteOff(address);
    // Without a worker nobody can say what the browser holds.
    const dropped = registration !== null && (!subscription || (await drop(registration, subscription)));
    // With no address to name, the server knows this device by the id it gave.
    const row = id ?? (address ? null : knownId());
    let told = true;
    try {
      if (row) await answerTo(() => removeRow(row));
      else if (address) await answerTo(() => api.unsubscribe(address));
    } catch (e) {
      const known = row ?? knownId();
      told = known !== null && (await gone(known));
      if (!told && !dropped) throw e;
    }
    // Turned on again meanwhile: what is kept now is the new device's.
    if (offNote() === null) return knownId() ? 'on' : 'off';
    keepId(null);
    if (told) unsure = null;
    // What the browser may still hold, or the server was not told, is for the next open.
    if (dropped && told) noteOff(null);
    return 'off';
  }

  /** Ends what a tap on off or Remove began, as the app opens. Never a message: the person has seen Off already. */
  async function finishOff(): Promise<void> {
    const registration = await env.registration();
    if (!registration) return;
    const subscription = await registration.pushManager.getSubscription();
    const address = offNote() || subscription?.endpoint;
    const dropped = !subscription || (await drop(registration, subscription));
    if (address) await within(api.unsubscribe(address), TRY_MS);
    // Turned on again meanwhile: what is kept now is the new device's.
    if (offNote() === null) return;
    keepId(null);
    if (dropped) noteOff(null);
  }

  /** Says the failure on the page, and its code in the console. */
  function report(e: unknown, aim: PushAim, words: string): PushFailed {
    const failed = e instanceof PushFailed ? new PushFailed(e.step, e, aim) : new PushFailed('phone', e, aim);
    console.error(words, failed.code);
    return failed;
  }

  /** After the answer: the server's key, this device's subscription, and the server told, all of it safe to do again. */
  async function register(stillHere: () => boolean): Promise<PushState> {
    const until = Date.now() + READY_MS;
    const left = () => Math.max(1_000, until - Date.now());
    const listed = api.list().then(idsOf, () => null);
    const config = await answerTo(() => api.config());
    if (!config.enabled || !config.publicKey) return 'not_offered';
    const subscription = await currentSubscription(env, config.publicKey, left);
    const kept = listedBefore && Date.now() < listedBefore.until ? listedBefore : null;
    const before = kept?.ids ?? (await within(listed, TRY_MS).catch(() => null));
    if (!stillHere()) {
      if (endings().off) noteOff(offNote() ?? '');
      return 'off';
    }
    const old = offNote();
    keepEndings(endings().count, false);
    noteOff(null);
    // The address an earlier turning off left with the server is not this one any more.
    if (old && old !== subscription.endpoint) void api.unsubscribe(old).catch(() => undefined);
    try {
      const device = await answerTo(() => api.subscribe(body(subscription), true), stillHere);
      if (!stillHere()) return 'off';
      stopped = false;
      keepId(device.id ?? null);
      return 'on';
    } catch (e) {
      if (!stillHere()) return 'off';
      // Not a failure yet: a try whose answer was lost may have stored the device, also when a later one was refused.
      const now = await within(api.list(), TRY_MS).then(idsOf, () => null);
      const id = knownId();
      const mine = now && (id && now.has(id) ? id : before && [...now].find((one) => !before.has(one)));
      if (mine) {
        stopped = false;
        keepId(mine);
        return 'on';
      }
      listedBefore = before && { ids: before, until: kept?.until ?? Date.now() + LISTED_MS };
      throw e;
    }
  }

  async function look(): Promise<PushState> {
    if (!env.supported()) return 'unsupported';
    const config = await api.config();
    if (!config.enabled) return 'not_offered';
    if (env.permission() === 'denied') return 'blocked';
    if (env.permission() !== 'granted') return 'off';
    // First what runs as the app opens: it may be ending a turning off, and a tap in the middle of that would be undone.
    await syncing;
    const subscription = await (await env.registration())?.pushManager.getSubscription();
    if (!subscription) return 'off';
    // The browser's own word is not enough: on is when the server has this device for the person signed in (issue #1779).
    // No id is kept here, so the quiet registering did not go through: asked once more, since Off could be false (issue #1782).
    const doubt = () => !stopped && !knownId() && (unsure !== null || offNote() === null);
    if (doubt()) await push.sync();
    const id = knownId();
    // An id kept since then: turned on in another window.
    if (stopped && !id) return 'stopped';
    const devices = await api.list();
    if (doubt() && devices.length > 0) throw unsure ?? new PushFailed('no_answer');
    return id && devices.some((device) => device.id === id) ? 'on' : 'off';
  }

  const push = {
    /** Whether this browser allowed notifications. Asks nobody anything. */
    allowed: (): boolean => env.supported() && env.permission() === 'granted',

    /** What the switch shows now. Never asks for anything. Throws PushFailed when this device could not be checked. */
    async state(): Promise<PushState> {
      try {
        return await look();
      } catch (e) {
        throw asFailed(e);
      }
    },

    /**
     * The tap on the switch and on the card. The browser's question is asked first, before anything is awaited, so it stays inside the
     * tap that a browser requires (Safari drops a request made after a network wait). Then the device subscribes and the server is
     * told. Throws PushFailed, and only after the server's own list did not have the device either.
     */
    async enable(): Promise<PushState> {
      if (!env.supported()) return 'unsupported';
      const from = endings().count;
      try {
        const permission = env.permission() === 'default' ? await question(env) : env.permission();
        if (permission === 'denied') return 'blocked';
        if (permission !== 'granted') return 'off';
        const next = await register(() => endings().count === from);
        if (next === 'on') forgetStoppedNotNow();
        return next;
      } catch (e) {
        if (env.permission() === 'denied') return 'blocked';
        throw report(e, 'on', 'Notifications not turned on');
      }
    },

    /** The switch off. Off holds from the tap on: after a lost answer, and after the app is opened again (issue #1782). */
    async disable(): Promise<PushState> {
      if (!env.supported()) return 'unsupported';
      try {
        return await turnOff(null);
      } catch (e) {
        throw report(e, 'off', 'Notifications not turned off');
      }
    },

    /**
     * Remove, under Your devices. For this device it is the same as the switch off, or the next open would register it again (issue
     * #1782). Which one this is must be known first, so where it is not the device is registered once more, which answers with its id;
     * without that answer nothing is removed. A device the server keeps off is not in the list, so it is another one then.
     */
    async remove(id: string): Promise<void> {
      try {
        await syncing;
        if (env.supported() && !stopped && !knownId() && offNote() === null && env.permission() === 'granted') {
          const registration = await env.registration(READY_MS);
          const held = async () => (await registration?.pushManager.getSubscription()) ?? null;
          if (await held()) await push.sync();
          if (!stopped && !knownId() && (await held())) throw unsure ?? new PushFailed('refused');
        }
        if (env.supported() && id === knownId()) await turnOff(id);
        else
          await answerTo(() => removeRow(id)).catch(async (e: unknown) => {
            if (!(await gone(id))) throw e;
          });
      } catch (e) {
        throw report(e, 'remove', 'Device not removed');
      }
    },

    /**
     * Run each time the staff area opens: a device that already has permission and a subscription is registered again under the
     * person now signed in (this is what moves a shared device to the next person, and what restores it after a sign-out). Quiet:
     * it never asks for permission and never shows an error. A device turned off here is not registered: what is left of that is done.
     * It never says that it was tapped, so the server refuses a device that must stay off until a tap (issue #1792).
     */
    async sync(): Promise<void> {
      const from = endings().count;
      const stillHere = () => endings().count === from;
      const run = (async () => {
        unsure = null;
        stopped = false;
        try {
          if (!env.supported()) return;
          if (offNote() !== null) return await finishOff();
          if (env.permission() !== 'granted') return;
          const config = await api.config();
          if (!config.enabled || !config.publicKey) return;
          const registration = await env.registration();
          const held = await registration?.pushManager.getSubscription();
          if (!held) return;
          if (!sameKey(held.options?.applicationServerKey, keyBytes(config.publicKey))) {
            // The server knows a device that must stay off by its address, which is about to change: asked while it is still this one.
            await within(api.subscribe(body(held)), TRY_MS);
            if (!stillHere()) return;
          }
          // After a change of the server's key the browser subscribes again, which a slow push service makes long (issue #1782).
          const until = Date.now() + READY_MS;
          const subscription = await currentSubscription(env, config.publicKey, () => Math.max(1_000, until - Date.now()));
          // Nothing can be sent to the address of before.
          if (subscription.endpoint !== held.endpoint) void api.unsubscribe(held.endpoint).catch(() => undefined);
          if (!stillHere()) {
            // Turned off meanwhile: a subscription made since then goes at the next open. After a sign-out the browser keeps it.
            if (endings().off) noteOff(offNote() ?? '');
            return;
          }
          // A late answer still gives the id.
          await within(api.subscribe(body(subscription)).then((device) => {
            if (stillHere()) keepId(device.id ?? null);
          }), TRY_MS);
        } catch (e) {
          if (e instanceof PushError && e.code === 'push_device_off') {
            stopped = stillHere();
            if (stopped) keepId(null);
            return;
          }
          // Notifications are a convenience: a failure here is not worth the person's attention.
          unsure = asFailed(e);
        }
      })();
      syncing = run;
      await run;
      if (syncing === run) syncing = null;
    },

    /** On sign-out: this device stops receiving this person's notifications. The browser keeps its subscription. */
    async forget(): Promise<void> {
      const last = endings();
      keepEndings(last.count + 1, last.off);
      stopped = false;
      try {
        if (!env.supported()) return;
        const subscription = await (await env.registration())?.pushManager.getSubscription();
        keepId(null);
        const address = subscription?.endpoint || offNote();
        if (address) await api.unsubscribe(address);
      } catch {
        // Signing out must never wait on, or fail because of, a notification.
      }
    },
  };
  return push;
}

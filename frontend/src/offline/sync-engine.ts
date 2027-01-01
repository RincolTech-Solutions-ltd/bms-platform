import { FORM_SLACK_MS, applyOutcome, beingChanged, mayChange, formMayHold, classify, classifyEntry, dueAt, expired, inOrder, markDiscarded, mayLeave, changedBy, neverSent, newItemRef, nextToSend, requeue, sendable, usedBy, type OutboxEntry, type OutboxItem, type SendOutcome } from './outbox';
import { SENT_FOR_MS } from '../app/tab-work';
import { DiscardedHere, WentMeanwhile, type OfflineStore, type Settled, type SettledHow } from './store';
import { ITEMS_SKIPPED_CODE, itemsSkipped } from './entries';
import { nextStep } from './read-order';

export { FORM_SLACK_MS };

// Sends the outbox (issue #458, ADR-067 decisions 4, 5 and 8): one sale at a time, oldest first, never two requests in
// flight; a failure of the network or the server backs off and keeps the order; an expired session is refreshed once and
// otherwise stops the engine until the person signs in; a refusal is kept with its words and reported, so a manager can
// have it sent again or discard it. Each send carries the item's Idempotency-Key and client sale id, so a send repeated
// after a lost answer, a reload or a crash is the same sale on the server. Since issue #812 (ADR-067 decision 13) the same
// queue carries the other daily entries (expenses, savings, banking, withdrawals, Buy stock, Move stock, usage), in the one
// order by when each was made; an entry is sent again under its own Idempotency-Key, and a refused entry is never reported
// to a manager: its maker fixes it in its form or discards it. Since issue #852 nothing is sent under another person's
// sign-in (a shared phone), and an item the server says another person's key holds is held for its maker, unchanged.

/** A server answer: the HTTP status and the parsed body. A thrown error means the request never got an answer. */
export interface Answer {
  status: number;
  body: unknown;
}

/** A reported refusal as the server holds it. */
export interface Decision {
  id: string;
  client_sale_id: string;
  status: 'open' | 'retry' | 'discarded' | 'recorded';
}

export interface SyncDeps {
  store: OfflineStore;
  scope: string;
  send(item: OutboxItem): Promise<Answer>;
  /**
   * The user id a request would go out under now (the access token's person), or null when unknown (issue #852). Another
   * person's: nothing of this outbox is sent. Its own person's: what was held for them goes again.
   */
  signedInAs?(): string | null;
  refreshSession(): Promise<boolean>;
  /** The last refresh got no answer at all (no network): a try to do again later, not a sign-in to ask for. */
  refreshUnreachable?(): boolean;
  /**
   * Our server answers the ping now, and the session with it (ADR-222). A try something else answered then counts as a try: this one
   * record is being stopped on its way (a firewall rule), and its maker is told in the end, as for a record the server cannot take.
   */
  serverUp?(): Promise<boolean>;
  report(item: OutboxItem): Promise<Decision>;
  decisions(clientSaleIds: string[]): Promise<Decision[]>;
  now(): number;
  /** Runs `fn` after `ms`; returns a cancel. */
  later(fn: () => void, ms: number): () => void;
  /**
   * Runs `fn` only while no other tab of this app syncs the same outbox, or resolves false without running it. Absent in
   * tests: there is one engine.
   */
  exclusive?(fn: () => Promise<void>): Promise<boolean>;
  /** The phone has no network at all, so a request cannot have left it. */
  noNetwork?(): boolean;
  /** The time by the server's clock, while it is known. */
  serverTime?(): number | undefined;
  /** An item is off the phone: this or another tab fixed or discarded it (issue #1734). */
  gone?(id: string): void;
}

/**
 * The one-tab guard of the browser (ADR-067 decision 4): a Web Lock named for the outbox, taken only if free; where Web Locks
 * are missing, a BroadcastChannel on which the tab that syncs says so, and the others wait for its word that it is done.
 */
export function browserTabLock(name: string): (fn: () => Promise<void>) => Promise<boolean> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (locks && typeof locks.request === 'function') {
    return (fn) =>
      locks
        .request(name, { ifAvailable: true }, async (lock) => {
          if (!lock) return false;
          await fn();
          return true;
        })
        .then((ran) => ran);
  }
  if (typeof BroadcastChannel === 'undefined') return async (fn) => (await fn(), true);
  const channel = new BroadcastChannel(name);
  let busyUntil = 0;
  channel.onmessage = (e: MessageEvent<{ busy: boolean; until?: number }>) => {
    busyUntil = e.data.busy ? (e.data.until ?? 0) : 0;
  };
  return async (fn) => {
    if (Date.now() < busyUntil) return false;
    // A tab that stops without saying so frees the outbox after this long.
    const say = () => channel.postMessage({ busy: true, until: Date.now() + 30_000 });
    say();
    const id = setInterval(say, 10_000);
    try {
      await fn();
    } finally {
      clearInterval(id);
      channel.postMessage({ busy: false });
    }
    return true;
  };
}

export interface SyncSnapshot {
  items: OutboxItem[];
  syncing: boolean;
  /** The session expired and could not be refreshed: nothing is sent until the person signs in again. */
  needsSignIn: boolean;
  /** The items a form of this tab is still waiting on (issue #844): never sent from here, and not counted as waiting. */
  formHeld?: string[];
  /** The items sent since the app was opened, each with the step at which this app learnt of it (read-order.ts). */
  sentSteps?: Record<string, number>;
  /** The entries that were fixed or discarded, by their old id (issue #1734): nothing goes under it any more. */
  settled?: Record<string, SettledHow>;
  /** Of these, the ones discarded in this tab since it was opened (issue #1815). */
  discardedHere?: string[];
  /** Sales that were on the phone, sent or discarded, and are past their day (issue #1798): shown nowhere, but their id is used. */
  past?: OutboxItem[];
  /** What the last Send again, Fix or Discard met, when it did nothing: the entry is settled, or it was `late`, as the entry was on its way (issue #1741). */
  notSent?: SettledHow | 'late';
  /** Which entry that is said of. */
  notSentId?: string;
}

/**
 * The server refuses the id of a discarded sale for good (ADR-067 decision 8), so for 30 days the phone still knows it: another sale is never saved under
 * it, to end as discarded though nobody discarded it (issue #1798).
 */
const idStaysUsed = (item: OutboxItem, now: number): boolean => item.state === 'discarded' && (item.discardedAt ?? 0) + SENT_FOR_MS > now;

/** What is kept of such a sale: not what was sold, nor to whom. */
const onlyItsId = (item: OutboxItem): OutboxItem => ({ ...item, request: undefined, lines: [] });

export class SyncEngine {
  private items: OutboxItem[] = [];
  private syncing = false;
  private needsSignIn = false;
  private running: Promise<void> | null = null;
  private again = false;
  /** Sync now was asked: the next run makes what is backing off due first, after it read the outbox again. */
  private dueNow = false;
  private cancelTimer: (() => void) | null = null;
  /** Another person is signed in (issue #852): nothing is sent until a new access token arrives. */
  private elsewhere = false;
  /** The held items went back in the queue for this sign-in of their maker; again only after another person was seen. */
  private released = false;
  private readonly listeners = new Set<() => void>();
  private snap: SyncSnapshot = { items: [], syncing: false, needsSignIn: false, formHeld: [] };
  /** The items a form of this tab wrote at save and still waits on (issue #844), known only in memory, so never stale. */
  private readonly formHeld = new Set<string>();
  private sentSteps: Record<string, number> = {};
  private settledIds: Record<string, SettledHow> = {};
  private discardedHere: string[] = [];
  private past: OutboxItem[] = [];
  private notSent: SettledHow | 'late' | undefined;
  private notSentId: string | undefined;
  private sweptSigns = false;
  /** The entries being taken off the phone just now. */
  private readonly taking = new Map<string, Promise<OutboxItem | undefined>>();
  /** What the last run read of the managers' decisions; undefined when it could not read them, or asked nothing. */
  private decided: 'open' | 'decided' | undefined;
  /** Sent already when the outbox was first read. */
  private sentBefore: Set<string> | null = null;

  constructor(private readonly deps: SyncDeps) {}

  snapshot = (): SyncSnapshot => this.snap;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private emit(): void {
    for (const { id, state } of this.items) {
      if (state === 'sent' && this.sentSteps[id] === undefined && !this.sentBefore?.has(id)) this.sentSteps = { ...this.sentSteps, [id]: nextStep() };
    }
    this.snap = { items: inOrder(this.items), syncing: this.syncing, needsSignIn: this.needsSignIn, formHeld: [...this.formHeld], sentSteps: this.sentSteps, settled: this.settledIds, discardedHere: this.discardedHere, past: this.past, notSent: this.notSent, notSentId: this.notSent && this.notSentId };
    this.listeners.forEach((l) => l());
  }

  /** Reads the person's outbox from the device and drops sent and discarded items past their day. */
  async load(): Promise<void> {
    const now = this.deps.now();
    const all = await this.deps.store.outbox(this.deps.scope);
    const over = all.filter((i) => expired(i, now));
    for (const old of over) {
      if (!idStaysUsed(old, now)) await this.deps.store.deleteItem(old.id);
      // Written once; a phone that cannot write it keeps it as it was, and the next start tries again.
      else if (old.request) await this.deps.store.putItem(onlyItsId(old)).catch(() => undefined);
    }
    // Also one that another tab dropped since this one last read the outbox.
    const dropped = this.items.filter((i) => (i.state === 'sent' || i.state === 'discarded') && !all.some((a) => a.id === i.id));
    this.past = [...new Map([...this.past, ...dropped, ...over].filter((i) => !i.entry).map((i) => [i.id, i])).values()];
    // One read back as on its way: the app ended, or another tab sends it now, so nobody here knows what became of that try (issue #1734).
    this.items = all.filter((i) => !expired(i, now)).map((i) => (i.state === 'sending' ? { ...i, lost: true, refusals: 0 } : i));
    await this.readSigns();
    this.sentBefore ??= new Set(this.items.filter((i) => i.state === 'sent').map((i) => i.id));
    // Issue #844: a form's hold that has passed, or is further ahead than any form holds (the clock moved back), is stale
    // and goes. One still within its time stays: another tab's form may be waiting on it.
    for (const stale of this.items.filter((i) => i.formUntil !== undefined && !this.formHeld.has(i.id) && !formMayHold(i, now))) {
      // Its form sent it, and nobody here knows what became of that (issue #1741).
      const cleared = { ...stale, formUntil: undefined, wasSent: true };
      await this.deps.store.putItem(cleared);
      this.items = this.items.map((i) => (i.id === stale.id ? cleared : i));
    }
    this.emit();
  }

  /** Reads which entries were fixed or discarded, here or in another tab, and takes away the signs that are past their time. */
  private async readSigns(): Promise<void> {
    const now = this.sweptSigns ? undefined : this.deps.serverTime?.();
    if (now !== undefined) {
      this.sweptSigns = true;
      // Old signs do no harm, so a clean-up that fails, as on a full phone, stops nothing: the next start tries it again.
      await this.deps.store.sweepSettled(now, SENT_FOR_MS).catch(() => undefined);
    }
    const signs = await this.deps.store.settled(this.deps.scope);
    // A form that is changing an entry which is no longer marked, or no longer waits: it went as it was, from a tab with an older version (issue #1741).
    const how = (key: string, s: Settled) => (s.how !== 'changing' ? s.how : ((entry) => (entry && beingChanged(entry) ? undefined : 'went'))(changedBy(this.items, key)));
    this.settledIds = Object.fromEntries(Object.entries(signs).flatMap(([id, s]) => { const now = how(id, s); return now ? [[id, now]] : []; }));
    // One that a tab wrote back in the very moment it was taken off.
    for (const { id } of this.items.filter((i) => this.settledIds[i.id])) await this.deps.store.deleteItem(id);
    this.items = this.items.filter((i) => !this.settledIds[i.id]);
    Object.keys(this.settledIds).forEach((id) => this.deps.gone?.(id));
  }

  private async save(item: OutboxItem): Promise<void> {
    await this.deps.store.putItem(item);
    this.items = [...this.items.filter((i) => i.id !== item.id), item];
    this.emit();
  }

  private async drop(id: string): Promise<void> {
    await this.deps.store.deleteItem(id);
    this.items = this.items.filter((i) => i.id !== id);
    this.emit();
  }

  /**
   * Puts a sale in the outbox; it is written to the device before this resolves. It is added, never written over: a sale
   * already queued under its client sale id (a second tap, another tab) stays as it is. An entry changed in its form takes the place of the one that was
   * there, in the one step of the store (issue #1741).
   */
  async queue(item: OutboxItem): Promise<boolean> {
    if (item.scope !== this.deps.scope) throw new Error('an outbox item belongs to its own person');
    let old: OutboxItem | undefined;
    try {
      old = await this.deps.store.addItem(item);
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'ConstraintError')) {
        // It says that this tab does not know yet how things stand on the phone.
        if (e instanceof DiscardedHere || e instanceof WentMeanwhile) await this.load().catch(() => undefined);
        throw e;
      }
      await this.load();
      return false;
    }
    if (old) {
      for (const id of [old.id, ...(old.fixing ?? [])].filter((k) => k !== item.id)) {
        this.settledIds = { ...this.settledIds, [id]: 'fixed' };
        this.deps.gone?.(id);
      }
    }
    this.items = [...this.items.filter((i) => i.id !== item.id && i.id !== old?.id), item];
    this.emit();
    return true;
  }

  /**
   * The entry that the form with `key` is changing (issue #1741), as the phone has it now, whichever tab began that; undefined for a form that makes a
   * new one. What this tab last read decides when the phone cannot be read.
   */
  async changing(key: string): Promise<OutboxItem | undefined> {
    const items = await this.deps.store.outbox(this.deps.scope).catch(() => this.items);
    return changedBy(items, key);
  }

  /**
   * Its maker changes an entry that was never sent (issue #1741), or a payment that was refused (issue #1829), in the form whose Idempotency-Key is `key`. It stays on the phone as it was, so it is
   * as safe as while it waited, and it is not sent until the form saves it or it is left as it was. False when it went, is used, or was taken off.
   */
  async change(id: string, key: string): Promise<boolean> {
    this.notSent = undefined;
    // Another tab may have made a sale of it.
    await this.load();
    const free = this.items.some((i) => i.id === id && i.entry && (beingChanged(i) || usedBy(i, this.items).length === 0));
    const item = free ? await this.deps.store.changeItem(this.deps.scope, id, (now) => (mayChange(now) ? { ...now, fixing: [...(now.fixing ?? []), key] } : undefined)) : undefined;
    return this.changed(id, item);
  }

  /** It is left as it was, and goes at the next run, as its turn comes. */
  async leaveAsItWas(id: string): Promise<boolean> {
    this.notSent = undefined;
    const item = await this.deps.store.changeItem(this.deps.scope, id, (now) => (beingChanged(now) ? { ...now, fixing: undefined } : undefined));
    const left = await this.changed(id, item);
    if (left) await this.load().catch(() => undefined);
    return left;
  }

  /** What a change on the phone gave: `item` is as it is now, or it was not to be changed any more, which is said. */
  private async changed(id: string, item: OutboxItem | undefined): Promise<boolean> {
    if (!item) {
      if (!(await this.onPhone(id))) this.deps.gone?.(id);
      await this.load();
      this.missed(id);
      return false;
    }
    this.items = this.items.map((i) => (i.id === id ? item : i));
    this.emit();
    return true;
  }

  /**
   * Issue #844: the form keeps its item on the phone at save, before its own request goes, marked in flight from the form
   * for `waitMs` and a little more. True when it was added (false: one under its id was there already, and stays).
   */
  async hold(item: OutboxItem, waitMs: number): Promise<boolean> {
    // Held in memory first, so the item never shows as waiting, even for the moment between its write and this.
    const before = this.formHeld.has(item.id);
    this.formHeld.add(item.id);
    let added = false;
    try {
      // `wasSent`: its request goes out now, and a phone that dies meanwhile never learns what became of it (issue #1741).
      added = await this.queue({ ...item, wasSent: true, formUntil: this.deps.now() + waitMs + FORM_SLACK_MS });
      return added;
    } finally {
      if (!added && !before) {
        this.formHeld.delete(item.id);
        this.emit();
      }
    }
  }

  /**
   * The server answered the form (a 2xx, or a refusal the form shows): its item is taken off the phone, but only while no
   * engine has tried it. One another tab sent meanwhile (the form's tab frozen past its hold) is left to the engines, which
   * hold its answer: taking it off then could lose a sale sent or a refusal kept.
   */
  async formAnswered(id: string): Promise<void> {
    this.formHeld.delete(id);
    const now = (await this.deps.store.outbox(this.deps.scope)).find((i) => i.id === id);
    if (now && now.state === 'queued' && now.attempts === 0) return this.drop(id);
    this.items = [...this.items.filter((i) => i.id !== id), ...(now ? [now] : [])];
    this.emit();
  }

  /** The form got no answer: its item is left to the engine, as one kept on the phone, under the same key. */
  async formUnanswered(id: string): Promise<void> {
    this.formHeld.delete(id);
    // Read from the device, as another tab may have written it since.
    const item = (await this.deps.store.outbox(this.deps.scope)).find((i) => i.id === id);
    if (item?.formUntil !== undefined) await this.save({ ...item, formUntil: undefined, wasSent: true });
    else this.emit();
  }

  /** A new access token arrived (a sign-in or a refresh): sending may go on, at once, and a held item may be its maker's to send. */
  resume(): void {
    if (!this.needsSignIn && !this.elsewhere && !this.items.some((i) => i.state === 'held')) return;
    this.needsSignIn = false;
    this.elsewhere = false;
    this.emit();
    void this.sync();
  }

  /** Sends what is due, one at a time; a call while a run is going asks for one more pass instead of a second run. */
  sync(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    const exclusive = this.deps.exclusive;
    const go = exclusive
      ? exclusive(async () => {
          // Another tab may have sent or queued since this one last read the outbox.
          await this.load();
          await this.run();
        }).then(async (ran) => {
          if (!ran) await this.load();
        })
      : this.run();
    this.running = go.finally(() => {
      this.running = null;
      this.syncing = false;
      this.emit();
      this.plan();
    });
    return this.running;
  }

  /**
   * Sync now, or the device came back online: what was backing off is due at once (the order is kept), then a run.
   * Failed items stay failed: they go again only when sent again on purpose.
   */
  async syncNow(): Promise<void> {
    this.dueNow = true;
    await this.sync();
  }

  /** Check again (issue #1766): a run, and what it read: nobody has decided yet, somebody has, or undefined when that could not be read. */
  async checkDecisions(): Promise<'open' | 'decided' | undefined> {
    this.decided = undefined;
    await this.syncNow();
    return this.decided;
  }

  /** What was backing off is due now. Runs inside the run, after the outbox was read again, so another tab's writes stand. */
  private async makeDue(): Promise<void> {
    const now = this.deps.now();
    for (const item of this.items.filter((i) => (i.state === 'queued' || i.state === 'sending') && i.nextAttemptAt > now)) {
      const due = await this.deps.store.changeItem(this.deps.scope, item.id, (i) => (i.state === item.state ? { ...i, nextAttemptAt: now } : undefined));
      if (due) this.items = this.items.map((i) => (i.id === item.id ? { ...i, nextAttemptAt: now } : i));
    }
    this.emit();
  }

  /** The item as the device has it now; one that was settled is not there, whatever another tab wrote in the same moment. */
  private async onPhone(id: string): Promise<OutboxItem | undefined> {
    const item = (await this.deps.store.outbox(this.deps.scope)).find((i) => i.id === id);
    return (await this.deps.store.settled(this.deps.scope))[id] ? undefined : item;
  }

  /**
   * Before a form sends under `id` (issue #1734): what became of its entry when it was fixed or discarded, in any tab and at any time. The outbox is
   * read again when it changed since, so the form goes by what is there now.
   */
  async settledAs(id: string): Promise<SettledHow | undefined> {
    const now = await this.onPhone(id);
    const here = this.items.find((i) => i.id === id);
    // Taken off with no sign, by a tab with the version before the signs.
    if (!now && here?.state === 'failed') this.deps.gone?.(id);
    if (now?.state !== here?.state || (!now && (await this.deps.store.settled(this.deps.scope))[id])) await this.load();
    return this.settledIds[id];
  }

  /**
   * The failed item as the device has it now, or undefined when another tab fixed, discarded or sent it meanwhile (issue #1734): then this tab
   * reads the outbox again, so its screen shows how things stand and says why nothing was sent.
   */
  private async stillFailed(id: string): Promise<OutboxItem | undefined> {
    this.notSent = undefined;
    const item = await this.onPhone(id);
    if (item?.state === 'failed') return item;
    if (!item) this.deps.gone?.(id);
    await this.load();
    this.notSent = this.settledIds[id];
    this.notSentId = id;
    this.emit();
    return undefined;
  }

  /** A failed item sent again now, by its seller or because a manager asked. */
  async sendAgain(id: string): Promise<void> {
    if (!(await this.stillFailed(id))) return;
    // In one step on the phone: one that is being changed, in any tab, is not sent (issue #1829).
    const item = await this.deps.store.changeItem(this.deps.scope, id, (now) => (now.state === 'failed' && !beingChanged(now) ? requeue(now, this.deps.now()) : undefined));
    if (!item) {
      // Another tab was first: the list shows what it did, or says that the entry is gone.
      if (await this.stillFailed(id)) await this.load();
      return;
    }
    this.items = this.items.map((i) => (i.id === id ? item : i));
    this.emit();
    await this.sync();
  }

  /**
   * A refused entry (not a sale) taken off the phone by the person who made it (issue #812): to fix it in its form, or to
   * discard it. No manager decides an entry: the server never heard of it. Returns the item, or undefined when it is not a
   * refused entry, or no longer one: another tab sent it again or took it off. Since issue #1741 also one that was never sent: whether it may go is
   * decided on the phone in the same step that takes it off, and {@link claim} is such a step too, so it is taken off or sent, never both. What is taken off leaves its sign (issue #1734); when the phone
   * cannot write that it rejects, and the entry stays.
   */
  async takeBack(id: string, how: SettledHow): Promise<OutboxItem | undefined> {
    // A second tap waits for the first and then does nothing (issue #1766): it is this tab, not another one, that was first.
    const first = this.taking.get(id);
    if (first) return first.then(() => undefined, () => undefined);
    const taken = this.takeOff(id, how).finally(() => this.taking.delete(id));
    this.taking.set(id, taken);
    return taken;
  }

  private async takeOff(id: string, how: SettledHow): Promise<OutboxItem | undefined> {
    if (!this.items.some((i) => i.id === id && mayLeave(i, this.items))) return undefined;
    this.notSent = undefined;
    const item = await this.deps.store.settle(this.deps.scope, id, { how, at: this.deps.serverTime?.() });
    if (item && how === 'discarded') this.discardedHere = [...this.discardedHere, id];
    try {
      await this.load();
      // Another tab was first (issue #1766): the list says what became of it, as for Send again.
      if (!item) this.missed(id);
    } catch {
      // It is off the phone, so what was typed is here alone and must reach its form, whatever the phone can read just now.
      if (item) {
        this.settledIds = { ...this.settledIds, [id]: how };
        this.items = this.items.filter((i) => i.id !== id);
        this.deps.gone?.(id);
        this.emit();
      }
    }
    return item;
  }

  /** Says why nothing was done with an entry: another tab settled it, or it was sent, or is on its way. */
  private missed(id: string): void {
    const now = this.items.find((i) => i.id === id);
    this.notSent = this.settledIds[id] ?? (now && now.state !== 'failed' && !neverSent(now) ? 'late' : undefined);
    this.notSentId = id;
    this.emit();
  }

  /**
   * Issue #1055 (ADR-151): a refused new item put right on the phone (its name, its prices), under the same temporary id, so
   * the sales and entries that use it still name it, and queued again in its own place in the order. One that was never sent (issue #1741) is changed
   * where it stands, and goes when its turn comes. False when nothing was changed.
   */
  async amendNewItem(id: string, change: Pick<OutboxEntry, 'body' | 'words'> & Partial<Pick<OutboxEntry, 'newItem' | 'newRecord'>>): Promise<boolean> {
    this.notSent = undefined;
    const failed = this.items.some((i) => i.id === id && i.state === 'failed');
    const item = await this.deps.store.changeItem(this.deps.scope, id, (now) => {
      const ref = newItemRef(now);
      if (!now.entry || !ref || (failed ? now.state !== 'failed' : !neverSent(now))) return undefined;
      const entry = { ...now.entry, ...change, body: { ...change.body, client_ref: ref } };
      // The server refused what it was, so of what it is now nothing was sent.
      return failed ? { ...requeue({ ...now, entry, error: undefined, refusals: 0, lost: undefined }, this.deps.now()), serverTries: undefined, wasSent: undefined } : { ...now, entry };
    });
    const changed = await this.changed(id, item);
    if (changed && failed) await this.sync();
    return changed;
  }

  private async run(): Promise<void> {
    this.notSent = undefined;
    do {
      this.again = false;
      if (this.dueNow) {
        this.dueNow = false;
        await this.makeDue();
      }
      await this.followDecisions();
      for (;;) {
        if (this.needsSignIn || this.elsewhere) return;
        await this.releaseHeld();
        // An item a form of this tab still waits on never goes from here, however late the form's answer is (issue #844).
        const item = nextToSend(this.items, this.deps.now(), [...this.formHeld]);
        if (!item) break;
        // Another person signed in (issue #852): the item stays as it is, and nothing more goes now.
        if (this.otherPerson()) return;
        // Read again just before it goes: a form (of this tab or another) may hold it or have taken it off meanwhile.
        const claimed = await this.claim(item.id);
        if (!claimed) {
          const fresh = await this.onPhone(item.id);
          this.items = [...this.items.filter((i) => i.id !== item.id), ...(fresh ? [fresh] : [])];
          this.emit();
          continue;
        }
        this.syncing = true;
        this.items = this.items.map((i) => (i.id === claimed.id ? claimed : i));
        this.emit();
        const outcome = await this.attempt(claimed);
        if (outcome === null) {
          // The refresh brought another person's session: the item waits as it did.
          await this.save({ ...claimed, state: 'queued' });
          return;
        }
        if (outcome.kind === 'auth') {
          this.needsSignIn = true;
          await this.save(applyOutcome(claimed, outcome, this.deps.now()));
          return;
        }
        const next = applyOutcome(claimed, outcome, this.deps.now());
        await this.save(next);
        // A refused sale is reported for a manager; a refused entry stays with its maker, who fixes or discards it.
        if (next.state === 'failed' && !next.entry) await this.reportFailure(next);
        // A failed item never holds up the ones behind it; one still backing off keeps the order.
        if (next.state === 'queued') break;
      }
    } while (this.again);
  }

  /**
   * Marks an item as on its way, as it is on the phone now and in one step (issue #1741): from here on nobody changes it or takes it off, and one that was
   * changed or taken off before is not sent as it was. Undefined when it may not go. One that was on its way already: nobody knows what became of that try.
   */
  private claim(id: string): Promise<OutboxItem | undefined> {
    return this.deps.store.changeItem(this.deps.scope, id, (now) => {
      if (beingChanged(now) || this.formHeld.has(id) || formMayHold(now, this.deps.now()) || (now.state !== 'queued' && now.state !== 'sending')) return undefined;
      return now.state === 'sending' ? { ...now, lost: true, refusals: 0 } : { ...now, state: 'sending' };
    });
  }

  /**
   * One send of a claimed item, with one refresh of an expired session. A refresh that got no answer (no network)
   * is a try to do again later, not a sign-in to ask for. Null when the refresh brought another person's session (issue #852): nothing goes under it.
   */
  private async attempt(item: OutboxItem): Promise<SendOutcome | null> {
    let outcome = await this.once(item);
    if (outcome.kind === 'auth') {
      if (await this.deps.refreshSession()) {
        if (this.otherPerson()) return null;
        outcome = await this.once(item);
      } else if (this.deps.refreshUnreachable?.()) outcome = { kind: 'retry', message: 'No connection to the server.' };
    }
    return outcome;
  }

  // JUSTIFICATION-A3: issue #852 asks for this guard; nothing in the engine knew whose sign-in a request goes out under.
  /** The request would go out under another person's sign-in (issue #852); the engine then stops until a new token. */
  private otherPerson(): boolean {
    const who = this.deps.signedInAs?.() ?? null;
    if (who === null || who === this.person()) return false;
    this.elsewhere = true;
    this.released = false;
    return true;
  }

  /** Once the maker is signed in, what was held for them goes back in the queue, unchanged: the same id and key. */
  private async releaseHeld(): Promise<void> {
    if (this.released || this.deps.signedInAs?.() !== this.person()) return;
    this.released = true;
    const now = this.deps.now();
    for (const item of this.items.filter((i) => i.state === 'held')) await this.save({ ...item, state: 'queued', wasSent: true, nextAttemptAt: now, error: undefined });
  }

  /** The person of this outbox: the user id in its scope. */
  private person(): string {
    return this.deps.scope.slice(this.deps.scope.indexOf('|') + 1);
  }

  private async once(item: OutboxItem): Promise<SendOutcome> {
    // Only a phone that knows it has no network, before and after, is sure that nothing went out.
    const none = this.deps.noNetwork?.() ?? false;
    try {
      const answer = await this.deps.send(item);
      const outcome = item.entry ? classifyEntry(answer.status, answer.body, item.entry.kind) : classify(answer.status, answer.body);
      if (outcome.kind === 'retry' && (answer.body as { code?: unknown } | null | undefined)?.code === 'app_updating' && (await this.deps.serverUp?.())) {
        return { kind: 'retry', message: 'The server could not take it just now.', answered: true };
      }
      // Issue #870: a list of items whose rows were skipped comes back with Fix, its stock never dropped quietly.
      const skipped = item.entry?.kind === 'items' && outcome.kind === 'sent' ? itemsSkipped(item.entry, answer.body) : null;
      if (outcome.kind === 'sent' && item.request?.customer_id && !(answer.body as { customer_id?: unknown }).customer_id) return { ...outcome, noCustomer: true };
      return skipped ? { kind: 'refused', code: ITEMS_SKIPPED_CODE, message: skipped.message, fix: skipped.fix } : outcome;
    } catch {
      const stayed = none && (this.deps.noNetwork?.() ?? false);
      return { kind: 'retry', message: 'No connection to the server.', unanswered: !stayed, stayed };
    }
  }

  private async reportFailure(item: OutboxItem): Promise<void> {
    try {
      const d = await this.deps.report(item);
      await this.save({ ...item, failureId: d.id, decision: d.status });
    } catch {
      // Reported on a later pass (followDecisions); the item stays failed on the device either way.
    }
  }

  /**
   * Reports failed items not yet reported, then reads what managers decided: a retry sends the item again, a discard
   * marks it discarded (shown for a day, never sent again), and a sale recorded meanwhile removes it.
   */
  private async followDecisions(): Promise<void> {
    const failed = this.items.filter((i) => i.state === 'failed' && !i.entry);
    for (const item of failed.filter((i) => !i.failureId)) await this.reportFailure(item);
    const reported = this.items.filter((i) => i.state === 'failed' && !i.entry && i.failureId);
    if (reported.length === 0) return;
    let decided: Decision[];
    try {
      decided = await this.deps.decisions(reported.map((i) => i.id));
    } catch {
      return;
    }
    this.decided = decided.some((d) => d.status !== 'open') ? 'decided' : 'open';
    for (const d of decided) {
      const item = this.items.find((i) => i.id === d.client_sale_id);
      if (!item || item.state !== 'failed') continue;
      if (d.status === 'discarded') await this.save(markDiscarded(item, this.deps.now()));
      else if (d.status === 'recorded') await this.drop(item.id);
      else if (d.status === 'retry') await this.save(requeue({ ...item, decision: 'retry' }, this.deps.now()));
      else if (d.status !== item.decision) await this.save({ ...item, decision: d.status });
    }
  }

  /** Wakes the engine when the head of the queue is due again. */
  private plan(): void {
    this.cancelTimer?.();
    this.cancelTimer = null;
    if (this.needsSignIn || this.elsewhere) return;
    // An item a form holds wakes nothing: the form gives it to the engine when it is done with it.
    // One waiting on a new item not sent yet wakes nothing either (issue #1055): it is due once that item is sent.
    const head = sendable(this.items, [...this.formHeld])[0];
    if (!head) return;
    const wait = Math.max(dueAt(head, this.deps.now()) - this.deps.now(), 0);
    this.cancelTimer = this.deps.later(() => void this.sync(), wait);
  }

  /** Stops the timer (the person signed out or the page is going). */
  stop(): void {
    this.cancelTimer?.();
    this.cancelTimer = null;
  }
}

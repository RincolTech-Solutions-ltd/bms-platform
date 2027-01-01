// @vitest-environment jsdom
import { AsyncLocalStorage, AsyncResource } from 'node:async_hooks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { retailMessage } from '../api/retail-errors';

// Issue #1734 (ADR-251): what a tab holds outlives it, for the same person alone, and one key is never in two tabs that live. Each tab here is the
// real module loaded afresh, with a sessionStorage of its own; localStorage and the browser's locks are shared, as in a browser.

const A = 'person-a';
const B = 'person-b';
const HOUR = 3_600_000;

class Store implements Storage {
  map = new Map<string, string>();
  /** The most characters it takes, as a full phone does. */
  room = Number.POSITIVE_INFINITY;
  /** Runs before each write: a tab that dies there throws. */
  before: (key: string) => void = () => undefined;
  /** It refuses without a word. */
  silent = false;
  /** Nothing more fits from now on. */
  fill() { this.room = [...this.map].reduce((n, [k, v]) => n + k.length + v.length, 0); }
  get length() { return this.map.size; }
  key(i: number) { return [...this.map.keys()][i] ?? null; }
  getItem(k: string) { return this.map.get(k) ?? null; }
  removeItem(k: string) { this.before(k); this.map.delete(k); }
  clear() { this.map.clear(); }
  setItem(k: string, v: string) {
    this.before(k);
    const rest = [...this.map].reduce((n, [key, value]) => (key === k ? n : n + key.length + value.length), 0);
    if (rest + k.length + v.length > this.room && this.silent) return;
    if (rest + k.length + v.length > this.room) throw new DOMException('full', 'QuotaExceededError');
    this.map.set(k, v);
  }
}

/** The phone as one tab sees it: its own writes at once, and what other tabs wrote only when it `hears` (issue #1793, measured in WebKit). */
class LateView extends Store {
  constructor(private phone: Store) { super(); this.hear(); }
  hear() { this.map = new Map(this.phone.map); }
  removeItem(k: string) { super.removeItem(k); this.phone.removeItem(k); }
  setItem(k: string, v: string) { super.setItem(k, v); this.phone.setItem(k, v); }
}

/** The phone as tabs that are open together see it: each its own writes at once, and those of the others `ms` later. */
class DelayedView extends LateView {
  constructor(phone: Store, private all: DelayedView[], private ms: number) { super(phone); all.push(this); }
  private tell(write: (map: Map<string, string>) => void) { this.all.filter((v) => v !== this).forEach((v) => (this.ms === 0 ? write(v.map) : setTimeout(() => write(v.map), this.ms))); }
  removeItem(k: string) { super.removeItem(k); this.tell((map) => map.delete(k)); }
  setItem(k: string, v: string) { super.setItem(k, v); this.tell((map) => map.set(k, v)); }
}

/** The browser's locks: one holder for each name, the others wait in turn; a tab that ends gives back all it holds and asks nothing more. */
class Locks {
  held = new Map<string, { tab: number; free: () => void }>();
  /** How long each request takes, as on a browser that is slow to start. */
  slow = 0;
  waiting: { name: string; tab: number; go: () => void }[] = [];
  of(tab: number) {
    const take = async (name: string, run: (lock: unknown) => unknown) => {
      let ended!: () => void;
      const end = new Promise<void>((r) => (ended = r));
      this.held.set(name, { tab, free: ended });
      try {
        return await Promise.race([Promise.resolve(run({ name })), end]);
      } finally {
        if (this.held.get(name)?.free === ended) this.free(name);
      }
    };
    return {
      query: async () => ({ held: [...this.held.keys()].map((name) => ({ name })), pending: [] }),
      request: async (name: string, options: { ifAvailable?: boolean; signal?: AbortSignal }, asked: (lock: unknown) => unknown) => {
        // What a tab asked runs as that tab, whoever let the lock go.
        const run = AsyncResource.bind(asked);
        if (this.slow > 0) await new Promise((r) => setTimeout(r, this.slow));
        if (!this.held.has(name)) return take(name, run);
        if (options.ifAvailable) return Promise.resolve(run(null));
        return new Promise((resolve, reject) => {
          const entry = { name, tab, go: () => resolve(take(name, run)) };
          this.waiting.push(entry);
          options.signal?.addEventListener('abort', () => {
            this.waiting = this.waiting.filter((w) => w !== entry);
            reject(new DOMException('gone', 'AbortError'));
          });
        });
      },
    };
  }
  free(name: string) {
    this.held.delete(name);
    const next = this.waiting.find((w) => w.name === name);
    this.waiting = this.waiting.filter((w) => w !== next);
    next?.go();
  }
  endTab(tab: number) {
    this.waiting = this.waiting.filter((w) => w.tab !== tab);
    for (const [name, h] of [...this.held]) if (h.tab === tab) { h.free(); this.free(name); }
  }
}

let phone: Store;
let locks: Locks;
let tabs = 0;

async function openTab(session = new Store(), withLocks = true, view: Store = phone) {
  const id = ++tabs;
  const own = withLocks ? locks.of(id) : undefined;
  const use = () => {
    vi.stubGlobal('sessionStorage', session);
    vi.stubGlobal('localStorage', view);
    Object.defineProperty(navigator, 'locks', { configurable: true, value: own });
  };
  use();
  vi.resetModules();
  const work = await import('./tab-work');
  const sent = await import('../api/sent-keys');
  const time = await import('../api/server-time');
  const forms = await import('../areas/staff/retail/idempotency');
  const tab = {
    session,
    view,
    locks: own,
    use,
    work, sent, time,
    settle: (person: string) => { use(); return work.settleTab(person); },
    type: (name: string, key: string, draft: unknown) => {
      use();
      forms.saveDraft(work.tabWork, name, { key, draft });
      work.tabWork.setItem(`retail-draft-busy:${name}`, '1');
    },
    /** Sends under `key` and gets no answer. */
    lose: async (key: string) => { use(); await sent.markSent(key, async () => { throw new TypeError('lost'); }).catch(() => undefined); },
    draft: (name: string) => (JSON.parse(session.getItem(`retail-draft:${name}`) ?? 'null') as { key: string; draft: unknown } | null),
    keys: () => [...session.map.keys()].filter((k) => k.startsWith('retail-draft:')).map((k) => (JSON.parse(session.getItem(k) ?? '{}') as { key: string }).key),
    close: () => locks.endTab(id),
  };
  return tab;
}

type OpenTab = Awaited<ReturnType<typeof openTab>>;
/** Every tab opens for `person` at the same moment, each with its own storage however their steps mix. */
async function settleTogether(tabs: OpenTab[], person: string) {
  const now = new AsyncLocalStorage<OpenTab>();
  const as = (of: (tab: OpenTab) => Store) => new Proxy({} as Store, {
    get: (_, name) => {
      const store = of(now.getStore()!);
      const value = Reflect.get(store, name) as unknown;
      return typeof value === 'function' ? value.bind(store) : value;
    },
  });
  vi.stubGlobal('sessionStorage', as((t) => t.session));
  vi.stubGlobal('localStorage', as((t) => t.view));
  Object.defineProperty(navigator, 'locks', { configurable: true, get: () => now.getStore()?.locks });
  await Promise.all(tabs.map((t) => now.run(t, () => t.work.settleTab(person))));
  await new Promise((r) => setTimeout(r, 20));
}

const answered = (status: number, code?: string) => async (): Promise<{ response: Response; error?: { code: string } }> => ({ response: new Response(null, { status }), ...(code ? { error: { code } } : {}) });
const hear = (t: { time: typeof import('../api/server-time') }, at: number) => t.time.hearServerTime(new Date(at).toUTCString());

beforeEach(() => {
  phone = new Store();
  locks = new Locks();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
});

describe('a closed tab', () => {
  it('gives the next tab of the same person its draft, and its save without an answer with key and body', async () => {
    const one = await openTab();
    await one.settle(A);
    one.type('expense:a:1', 'k-typed', { amount: '500' });
    one.type('withdrawal:a:1', 'k-lost', { amount: '900' });
    one.sent.keepSent('k-lost', { amount: '900' }, { amount_minor: 900 });
    await one.lose('k-lost');
    one.sent.keepSent('k-lost', { amount: '900' }, { amount_minor: 900 });
    one.close();
    const two = await openTab();
    await two.settle(A);
    expect(two.draft('expense:a:1')).toEqual({ key: 'k-typed', draft: { amount: '500' } });
    expect(two.draft('withdrawal:a:1')?.key).toBe('k-lost');
    expect(two.sent.keyMayBeRecorded('k-lost')).toBe(true);
    expect(two.sent.keyMayBeRecorded('k-typed')).toBe(false);
    expect(two.sent.sentAs('k-lost', { amount: '900' })).toEqual({ amount_minor: 900 });
  });

  it('gives nothing to another person, who finds no trace of it on any screen', async () => {
    const one = await openTab();
    await one.settle(A);
    one.type('platform-payment:t1', 'k1', { amount: '500' });
    await one.lose('pay-k1');
    one.close();
    const two = await openTab();
    await two.settle(B);
    expect(two.session.map.size).toBe(1);
    expect(two.work.saveWithoutAnswer(B)).toBe(false);
    expect(two.sent.somethingUnanswered()).toBe(false);
    expect(await two.work.unansweredInOtherTab()).toBe(false);
    two.close();
    const three = await openTab();
    await three.settle(A);
    expect(three.draft('platform-payment:t1')?.key).toBe('k1');
    expect(three.sent.keyMayBeRecorded('pay-k1')).toBe(true);
  });

  it('keeps an untouched form, and a finished one, nowhere', async () => {
    const one = await openTab();
    await one.settle(A);
    one.work.tabWork.setItem('retail-draft:expense:a:1', JSON.stringify({ key: 'k', draft: {} }));
    one.type('usage:a:1', 'k2', { reason: 'x' });
    one.work.tabWork.removeItem('retail-draft:usage:a:1');
    one.work.tabWork.removeItem('retail-draft-busy:usage:a:1');
    expect(phone.map.size).toBe(0);
  });

  it('gives a draft back for a day, and a save without an answer for longer', async () => {
    const one = await openTab();
    await one.settle(A);
    hear(one, Date.now());
    one.type('expense:a:1', 'k-typed', { amount: '500' });
    one.type('withdrawal:a:1', 'k-lost', { amount: '900' });
    await one.lose('k-lost');
    one.close();
    vi.setSystemTime(Date.now() + 25 * HOUR);
    const two = await openTab();
    hear(two, Date.now());
    await two.settle(A);
    expect(two.keys()).toEqual(['k-lost']);
    vi.useRealTimers();
  });

  it('keeps the first hour of a draft over a page load, so typing on never makes it last longer', async () => {
    const start = Date.now();
    const one = await openTab();
    hear(one, start);
    await one.settle(A);
    one.type('expense:a:1', 'k', { amount: '5' });
    one.close();
    vi.setSystemTime(start + 20 * HOUR);
    const again = await openTab(one.session);
    hear(again, start + 20 * HOUR);
    await again.settle(A);
    again.type('expense:a:1', 'k', { amount: '55' });
    again.close();
    vi.setSystemTime(start + 25 * HOUR);
    const two = await openTab();
    hear(two, start + 25 * HOUR);
    await two.settle(A);
    expect(two.keys()).toEqual([]);
  });
});

it('a draft handed from tab to tab is as old as it was', async () => {
  const start = Date.now();
  const one = await openTab();
  hear(one, start);
  await one.settle(A);
  one.type('expense:a:1', 'k', { amount: '5' });
  one.close();
  vi.setSystemTime(start + 20 * HOUR);
  const two = await openTab();
  hear(two, start + 20 * HOUR);
  await two.settle(A);
  expect(two.keys()).toEqual(['k']);
  two.close();
  vi.setSystemTime(start + 25 * HOUR);
  const three = await openTab();
  hear(three, start + 25 * HOUR);
  await three.settle(A);
  expect(three.keys()).toEqual([]);
});

describe('two tabs', () => {
  it('that live never share a key: the second takes nothing of the first', async () => {
    const one = await openTab();
    await one.settle(A);
    one.type('expense:a:1', 'k1', { amount: '500' });
    await one.lose('k1');
    const two = await openTab();
    await two.settle(A);
    expect(two.keys()).toEqual([]);
    expect(two.sent.somethingUnanswered()).toBe(false);
    expect(await two.work.unansweredInOtherTab()).toBe(true);
    expect(await two.work.draftWouldBeLost()).toBe(false);
  });

  // At the very same moment, in a real browser: layout/tab-work.layout.test.ts.
  it('that open one after the other do not both take what a closed one left', async () => {
    const gone = await openTab();
    await gone.settle(A);
    gone.type('expense:a:1', 'k1', { amount: '500' });
    await gone.lose('k1');
    gone.type('banking:a:1', 'k2', { amount: '7' });
    gone.close();
    const two = await openTab();
    const three = await openTab();
    await two.settle(A);
    await three.settle(A);
    expect([...two.keys(), ...three.keys()].sort()).toEqual(['k1', 'k2']);
  });

  it('of which one was copied by the browser: the copy starts with none of the keys', async () => {
    const one = await openTab();
    await one.settle(A);
    one.type('expense:a:1', 'k1', { amount: '500' });
    await one.lose('k1');
    const copied = new Store();
    one.session.map.forEach((v, k) => copied.map.set(k, v));
    const two = await openTab(copied);
    await two.settle(A);
    expect(two.keys()).toEqual([]);
    expect(one.keys()).toEqual(['k1']);
    expect(two.sent.somethingUnanswered()).toBe(false);
  }, 10_000);

  it('never write over each other: a draft of the same form waits while this tab has one, and comes back at a later start', async () => {
    const one = await openTab();
    await one.settle(A);
    const two = await openTab();
    await two.settle(A);
    one.type('expense:a:1', 'k1', { amount: '1' });
    two.type('expense:a:1', 'k2', { amount: '2' });
    one.close();
    two.close();
    const three = await openTab(two.session);
    await three.settle(A);
    expect(three.draft('expense:a:1')?.key).toBe('k2');
    three.work.tabWork.removeItem('retail-draft:expense:a:1');
    three.work.tabWork.removeItem('retail-draft-busy:expense:a:1');
    three.close();
    const four = await openTab();
    await four.settle(A);
    expect(four.draft('expense:a:1')?.key).toBe('k1');
  });
});

// The locks are in order and what is read from the phone is not: a tab that gets a lock may still see the record as it was (issue #1793).
describe('a tab that sees late what another one wrote', () => {
  const records = () => [...phone.map].filter(([k]) => k.startsWith('bms-tab-work:')).map(([, v]) => v);
  async function closedWith(...keys: string[]) {
    const gone = await openTab();
    hear(gone, Date.now());
    await gone.settle(A);
    for (const k of keys) {
      gone.type(`expense:a:${k}`, k, { amount: '500' });
      await gone.lose(k);
    }
    gone.close();
    return gone;
  }

  it('does not take what the other took, and leaves nothing behind that would bring it back', async () => {
    await closedWith('k1', 'k2');
    const views = [new LateView(phone), new LateView(phone)];
    const two = await openTab(undefined, true, views[0]);
    const three = await openTab(undefined, true, views[1]);
    await two.settle(A);
    await three.settle(A);
    expect([two.keys().sort(), three.keys()]).toEqual([['k1', 'k2'], []]);
    expect(records()).toHaveLength(1);
    // Closed, it leaves them to the next one as before, though a tab that was refused them is still open.
    two.close();
    const four = await openTab();
    await four.settle(A);
    expect(four.keys().sort()).toEqual(['k1', 'k2']);
    expect(four.sent.keyMayBeRecorded('k1')).toBe(true);
  });

  it('takes all of it, also when something is written here in the middle (issue #1798)', async () => {
    await closedWith('k1', 'k2');
    const two = await openTab();
    const ask = two.locks!.request;
    const free: boolean[] = [];
    two.locks!.request = async (name, options, run) => {
      // It has k1 and not yet k2, and neither is in this tab: a form writes.
      if (name === 'bms-tab-entry:k2') {
        two.work.tabWork.setItem('retail-draft:other', '{}');
        free.push(!locks.held.has('bms-tab-entry:k1'));
      }
      return ask(name, options, run);
    };
    await two.settle(A);
    expect(free).toEqual([false]);
    expect(two.keys().filter(Boolean).sort()).toEqual(['k1', 'k2']);
  });

  it('still gets what the other could not take, because it has that form open', async () => {
    await closedWith('k1', 'k2');
    const views = [new LateView(phone), new LateView(phone)];
    const busy = new Store();
    const two = await openTab(busy, true, views[0]);
    two.type('expense:a:k2', 'own', { amount: '1' });
    const three = await openTab(undefined, true, views[1]);
    await two.settle(A);
    await three.settle(A);
    expect([two.keys().sort(), three.keys()]).toEqual([['k1', 'own'], ['k2']]);
  });

  it('and was ended by the phone: it gives up its copy, with its mark, to the one that took it over', async () => {
    const one = await openTab();
    await one.settle(A);
    one.type('withdrawal:a:1', 'k', { amount: '900' });
    one.close();
    const before = new LateView(phone);
    const two = await openTab();
    await two.settle(A);
    // It sent it as it was ended, which the record it left does not say.
    one.session.map.set('bms-key-sent:k', '1');
    const woken = await openTab(one.session, true, before);
    const settled = woken.settle(A);
    setTimeout(() => before.hear(), 100);
    await settled;
    expect(woken.keys()).toEqual([]);
    two.use();
    two.type('withdrawal:a:1', 'k', { amount: '9000' });
    expect(two.keys()).toEqual(['k']);
    expect(two.sent.keyMayBeRecorded('k')).toBe(true);
  }, 10_000);

  it('and finds no record that has its entry: it is shown in both rather than in none', async () => {
    const one = await closedWith('k');
    const before = new LateView(phone);
    const two = await openTab();
    await two.settle(A);
    const woken = await openTab(one.session, true, before);
    await woken.settle(A);
    expect([two.keys(), woken.keys()]).toEqual([['k'], ['k']]);
    // Both send it: the server keeps one entry for a key, answers the same one again and refuses a changed one (RetailIdempotencyProtocolIT).
    const recorded = new Map<string, string>();
    const server = (body: string) => async () => {
      const first = recorded.get('k') ?? body;
      recorded.set('k', first);
      return first === body ? answered(201)() : answered(422, 'idempotency_key_reused')();
    };
    [two, woken].forEach((tab) => hear(tab, Date.now()));
    const send = (tab: typeof two, body: string) => { tab.use(); return tab.sent.markSent('k', server(body)); };
    expect((await send(two, '500')).response.status).toBe(201);
    expect((await send(woken, '500')).response.status).toBe(201);
    expect(woken.sent.somethingUnanswered()).toBe(false);
    const changed = await send(woken, '900');
    expect(retailMessage(changed.error, 422)).toMatch(/first entry sent from this form was saved, and this is a different one, so it was not saved/);
    expect([...recorded]).toEqual([['k', '500']]);
  }, 10_000);

  describe.each([0, 2, 5])('%s ms late', (ms) => {
    it.each(['a draft', 'a save with no answer'])('%s in two tabs that load again together is in one of them after it', async (what) => {
      const [one, two] = [await openTab(), await openTab()];
      for (const tab of [one, two]) {
        await tab.settle(A);
        tab.type('expense:a:1', 'k', { amount: '500' });
        if (what !== 'a draft') await tab.lose('k');
      }
      one.close();
      two.close();
      const views: DelayedView[] = [];
      const again = [await openTab(one.session, true, new DelayedView(phone, views, ms)), await openTab(two.session, true, new DelayedView(phone, views, ms))];
      await settleTogether(again, A);
      expect(again.flatMap((t) => t.keys())).toEqual(['k']);
      const has = again.find((t) => t.keys().length > 0)!;
      expect([...has.session.map.keys()].includes('bms-key-sent:k')).toBe(what !== 'a draft');
      // And it is in the record of that tab, so closing it loses nothing.
      again.forEach((t) => t.close());
      const later = await openTab();
      await later.settle(A);
      expect(later.keys()).toEqual(['k']);
    }, 10_000);
  });

  it.each(['finished', 'given up for a new entry'])('an entry that one tab has %s is free: what another tab made of it shows in a new tab', async (how) => {
    const one = await closedWith('k');
    const before = new LateView(phone);
    const two = await openTab();
    await two.settle(A);
    const woken = await openTab(one.session, true, before);
    await woken.settle(A);
    expect([two.keys(), woken.keys()]).toEqual([['k'], ['k']]);
    two.use();
    two.sent.forgetKey('k');
    if (how === 'finished') {
      two.work.tabWork.removeItem('retail-draft:expense:a:k');
      two.work.tabWork.removeItem('retail-draft-busy:expense:a:k');
    } else two.type('expense:a:k', 'k-new', { amount: '1' });
    woken.use();
    woken.type('expense:a:k', 'k', { amount: '900' });
    woken.close();
    const three = await openTab();
    await three.settle(A);
    expect(three.draft('expense:a:k')).toEqual({ key: 'k', draft: { amount: '900' } });
  }, 10_000);

  it('a tab whose person signs out gives back the entries it took, though it stays open', async () => {
    await closedWith('k1');
    const two = await openTab();
    await two.settle(A);
    expect(two.keys()).toEqual(['k1']);
    two.work.signedOutOfTab(A);
    await two.settle(B);
    const three = await openTab();
    await three.settle(A);
    expect(three.keys()).toEqual(['k1']);
  });
});

// The phone ends a tab: its locks go and its sessionStorage stays (the review of #1761).
describe('a tab that the phone ended comes back', () => {
  async function takenOver() {
    const one = await openTab();
    await one.settle(A);
    one.type('withdrawal:a:1', 'k', { amount: '900' });
    one.close();
    const two = await openTab();
    await two.settle(A);
    expect(two.keys()).toEqual(['k']);
    return { one, two };
  }

  it('after another took over what it held: both are open, and the key is in one of them', async () => {
    const { one, two } = await takenOver();
    const woken = await openTab(one.session);
    await woken.settle(A);
    expect(woken.keys()).toEqual([]);
    two.use();
    expect(two.keys()).toEqual(['k']);
    two.type('withdrawal:a:1', 'k', { amount: '9000' });
    await two.lose('k');
    expect(two.sent.keyMayBeRecorded('k')).toBe(true);
    woken.use();
    expect(await woken.work.unansweredInOtherTab()).toBe(true);
  });

  it('after another took it, sent it with no answer and closed: the mark is there, in this tab and in every later one', async () => {
    const { one, two } = await takenOver();
    await two.lose('k');
    two.close();
    const woken = await openTab(one.session);
    await woken.settle(A);
    expect(woken.keys()).toEqual(['k']);
    expect(woken.sent.keyMayBeRecorded('k')).toBe(true);
    woken.close();
    const later = await openTab();
    await later.settle(A);
    expect(later.sent.keyMayBeRecorded('k')).toBe(true);
  });

  it('after another took it and got its answer: nothing of it is left to send', async () => {
    const { one, two } = await takenOver();
    await two.sent.markSent('k', answered(201));
    two.work.tabWork.removeItem('retail-draft:withdrawal:a:1');
    const woken = await openTab(one.session);
    await woken.settle(A);
    expect(woken.keys()).toEqual([]);
  });

  it('with another person in it, it does not put back what was taken', async () => {
    const { one, two } = await takenOver();
    const woken = await openTab(one.session);
    await woken.settle(B);
    expect(woken.keys()).toEqual([]);
    expect([...phone.map.values()].filter((v) => v.includes('withdrawal'))).toHaveLength(1);
    two.close();
    const later = await openTab();
    await later.settle(A);
    expect(later.keys()).toEqual(['k']);
  });

  it('what never fitted in its record is still its own', async () => {
    const one = await openTab();
    await one.settle(A);
    phone.room = 0;
    one.type('withdrawal:a:1', 'k', { amount: '900' });
    await one.lose('k');
    one.close();
    phone.room = Number.POSITIVE_INFINITY;
    const woken = await openTab(one.session);
    await woken.settle(A);
    expect(woken.keys()).toEqual(['k']);
    expect(woken.sent.keyMayBeRecorded('k')).toBe(true);
  });

  /** `one` holds it and never sent it; `two`, which died in the middle of the hand-over, holds it too and sent it. */
  async function inTwoRecords() {
    const { one, two } = await takenOver();
    const record = [...phone.map.keys()].find((k) => k.startsWith('bms-tab-work:'))!;
    const id = (JSON.parse(one.session.getItem('bms-tab')!) as { id: string }).id;
    phone.map.set(`bms-tab-work:${A}|${id}`, phone.map.get(record)!);
    await two.lose('k');
    two.close();
    return { one, two };
  }

  it('one key in two records: that it was sent wins, whichever tab opens first', async () => {
    const { one } = await inTwoRecords();
    const woken = await openTab(one.session);
    await woken.settle(A);
    expect(woken.keys()).toEqual(['k']);
    expect(woken.sent.keyMayBeRecorded('k')).toBe(true);
  });

  it('one key in two records, taken by a third tab: it has the mark', async () => {
    await inTwoRecords();
    const three = await openTab();
    await three.settle(A);
    expect(three.keys()).toEqual(['k']);
    expect(three.sent.keyMayBeRecorded('k')).toBe(true);
  });

  it('one key in two tabs that both wake: the later one gives it up to the one that is open, with its mark', async () => {
    const { one, two } = await inTwoRecords();
    const id = (JSON.parse(one.session.getItem('bms-tab')!) as { id: string }).id;
    // The first one is open again and has not looked at the other yet.
    let free!: () => void;
    let freeEntry!: () => void;
    void locks.of(99).request(`bms-tab:${id}`, {}, () => new Promise<void>((r) => (free = r)));
    void locks.of(99).request('bms-tab-entry:k', {}, () => new Promise<void>((r) => (freeEntry = r)));
    const later = await openTab(two.session);
    await later.settle(A);
    expect(later.keys()).toEqual([]);
    free();
    freeEntry();
    await new Promise((r) => setTimeout(r, 0));
    const first = await openTab(one.session);
    await first.settle(A);
    expect(first.keys()).toEqual(['k']);
    expect(first.sent.keyMayBeRecorded('k')).toBe(true);
  });

  it('an open tab takes the mark that another gave it', async () => {
    const one = await openTab();
    await one.settle(A);
    one.type('withdrawal:a:1', 'k', { amount: '900' });
    const name = [...phone.map.keys()].find((k) => k.startsWith('bms-tab-work:'))!;
    const record = JSON.parse(phone.map.get(name)!) as { items: object[] };
    phone.map.set(name, JSON.stringify({ items: [{ ...record.items[0], sent: [{ key: 'k', mark: '1' }] }], open: true }));
    one.type('withdrawal:a:1', 'k', { amount: '9000' });
    expect(one.sent.keyMayBeRecorded('k')).toBe(true);
    expect(phone.map.get(name)).toContain('"sent"');
  });
});

describe('a tab that dies while it takes over', () => {
  // Every write of the hand-over in turn is the last thing the tab does.
  for (let step = 0; step < 16; step += 1) {
    it(`at write ${step + 1}: the next tab has the save once, with its mark, and nobody else has it`, async () => {
      const one = await openTab();
      await one.settle(A);
      one.type('withdrawal:a:1', 'k1', { amount: '900' });
      await one.lose('k1');
      one.close();
      const dying = await openTab();
      let writes = 0;
      const die = () => { if (writes++ >= step) throw new Error('the tab is gone'); };
      dying.session.before = die;
      phone.before = die;
      await dying.settle(A);
      dying.close();
      phone.before = () => undefined;
      const three = await openTab();
      const four = await openTab();
      await three.settle(A);
      await four.settle(A);
      expect([...three.keys(), ...four.keys()]).toEqual(['k1']);
      const has = three.keys().length > 0 ? three : four;
      has.use();
      expect(has.sent.keyMayBeRecorded('k1')).toBe(true);
    });
  }
});

describe('sign-out', () => {
  it('clears what was only typed and keeps the save without an answer, for this person alone', async () => {
    const one = await openTab();
    await one.settle(A);
    one.type('expense:a:1', 'k-typed', { amount: '500' });
    one.type('withdrawal:a:1', 'k-lost', { amount: '900' });
    await one.lose('k-lost');
    expect(one.work.saveWithoutAnswer(A)).toBe(true);
    one.work.signedOutOfTab(A);
    expect(one.keys()).toEqual([]);
    expect(one.sent.somethingUnanswered()).toBe(false);
    expect([...phone.map.values()].join()).not.toContain('k-typed');
    // Another person in the same tab, then the first one again.
    await one.settle(B);
    expect(one.keys()).toEqual([]);
    expect(one.work.saveWithoutAnswer(B)).toBe(false);
    one.type('expense:b:1', 'k-b', { amount: '1' });
    one.work.signedOutOfTab(B);
    await one.settle(A);
    expect(one.keys()).toEqual(['k-lost']);
    expect(one.sent.keyMayBeRecorded('k-lost')).toBe(true);
  });

  it.each(['ended by the phone', 'open'])('clears the plain drafts of another tab, %s, before it writes anything, and keeps its save without an answer', async (how) => {
    const other = await openTab();
    await other.settle(A);
    other.type('expense:a:1', 'k-typed', { amount: '500' });
    other.type('withdrawal:a:1', 'k-lost', { amount: '900' });
    await other.lose('k-lost');
    if (how !== 'open') other.close();
    const one = await openTab();
    await one.settle(B);
    await one.settle(A);
    one.work.signedOutOfTab(A);
    const next = how === 'open' ? other : await openTab(other.session);
    await next.settle(B);
    expect(next.keys()).toEqual([]);
    expect([...phone.map.values()].join()).not.toContain('k-typed');
    next.close();
    one.close();
    const back = await openTab();
    await back.settle(A);
    expect(back.keys()).toEqual(['k-lost']);
  });

  it('in another tab: this open one, with the same person, holds no plain draft from before it, and one typed after it stays', async () => {
    const other = await openTab();
    await other.settle(A);
    other.type('expense:a:1', 'k-before', { amount: '500' });
    const one = await openTab();
    await one.settle(A);
    one.work.signedOutOfTab(A);
    other.type('banking:a:1', 'k-noticed', { amount: '1' });
    expect(other.keys()).toEqual(['k-noticed']);
    other.type('banking:a:1', 'k-after', { amount: '7' });
    other.close();
    const again = await openTab(other.session);
    await again.settle(A);
    expect(again.keys()).toEqual(['k-after']);
  });

  it('asks nothing when nothing went without an answer', async () => {
    const one = await openTab();
    await one.settle(A);
    one.type('expense:a:1', 'k', { amount: '500' });
    await one.sent.markSent('k', answered(422, 'validation_failed'));
    expect(one.work.saveWithoutAnswer(A)).toBe(false);
  });

  it('while a save is on its way: an answer that comes later settles what was kept, and leaves no mark for the next person', async () => {
    const one = await openTab();
    await one.settle(A);
    one.type('expense:a:1', 'k', { amount: '500' });
    let answer!: (a: unknown) => void;
    const save = one.sent.markSent('k', () => new Promise((r) => (answer = r)));
    one.work.signedOutOfTab(A);
    await one.settle(B);
    answer(await answered(201)());
    await save;
    expect(one.sent.somethingUnanswered()).toBe(false);
    one.work.signedOutOfTab(B);
    await one.settle(A);
    expect(one.keys()).toEqual([]);
  });

  it('another person signing in without a sign-out before gets nothing of the first one, who gets all of it back', async () => {
    const one = await openTab();
    await one.settle(A);
    one.type('expense:a:1', 'k', { amount: '500' });
    one.close();
    const same = await openTab(one.session);
    await same.settle(B);
    expect(same.keys()).toEqual([]);
    same.close();
    const two = await openTab();
    await two.settle(A);
    expect(two.keys()).toEqual(['k']);
  });
});

describe('a phone with no room', () => {
  it('keeps what was sent before what was only typed, and says that a draft would be lost', async () => {
    const one = await openTab();
    await one.settle(A);
    one.type('withdrawal:a:1', 'k-lost', { amount: '900' });
    await one.lose('k-lost');
    phone.room = 420;
    one.type('expense:a:1', 'k-typed', { note: 'x'.repeat(400) });
    expect(one.keys().sort()).toEqual(['k-lost', 'k-typed']);
    expect(await one.work.draftWouldBeLost()).toBe(true);
    one.close();
    const two = await openTab();
    await two.settle(A);
    expect(two.keys()).toEqual(['k-lost']);
  });

  it('has no older copy left that says a sent key was never sent', async () => {
    const one = await openTab();
    await one.settle(A);
    one.type('withdrawal:a:1', 'k', { amount: '900' });
    phone.room = [...phone.map].reduce((n, [k, v]) => n + k.length + v.length, 0);
    await one.lose('k');
    one.close();
    const two = await openTab();
    await two.settle(A);
    expect(two.keys()).toEqual([]);
  });

  it('moves over what fits only once', async () => {
    const one = await openTab();
    await one.settle(A);
    one.type('withdrawal:a:1', 'k', { note: 'x'.repeat(300) });
    await one.lose('k');
    one.close();
    phone.room = [...phone.map].reduce((n, [k, v]) => n + k.length + v.length, 0) + 60;
    const two = await openTab();
    await two.settle(A);
    expect(two.keys()).toEqual(['k']);
    expect(phone.map.size).toBe(1);
  });
});

// Asked in the review of #1738: a page load would forget the mark, and the payment could go again under a new key.
describe.each([['refuses aloud', false], ['drops a write without a word', true]])('the storage of the tab is full and %s', (_how, silent) => {
  const full = async () => {
    const one = await openTab();
    await one.settle(A);
    one.type('withdrawal:a:1', 'k', { amount: '900' });
    one.session.fill();
    one.session.silent = silent;
    const { pageHoldsWork } = await import('./screen-files');
    expect(pageHoldsWork()).toBe(false);
    await one.lose('k');
    return { one, pageHoldsWork };
  };

  it('the page knows of the save without an answer, and nothing loads by itself over it until it is answered', async () => {
    const { one, pageHoldsWork } = await full();
    expect(one.session.getItem('bms-key-sent:k')).toBeNull();
    expect(pageHoldsWork()).toBe(true);
    expect(one.sent.somethingUnanswered()).toBe(true);
    expect(one.work.saveWithoutAnswer(A)).toBe(true);
    await one.sent.markSent('k', answered(201));
    expect(pageHoldsWork()).toBe(false);
    expect(one.sent.somethingUnanswered()).toBe(false);
  });

  it('a page load by a tap, or the app closed: the mark comes back from what the phone kept', async () => {
    const { one } = await full();
    one.close();
    const again = await openTab(one.session);
    expect(again.sent.keyMayBeRecorded('k')).toBe(false);
    await again.settle(A);
    expect(again.sent.keyMayBeRecorded('k')).toBe(true);
    again.close();
    const next = await openTab();
    await next.settle(A);
    expect(next.keys()).toEqual(['k']);
    expect(next.sent.keyMayBeRecorded('k')).toBe(true);
  });

  it('the phone has no room for it either: the page holds it all the same', async () => {
    const one = await openTab();
    await one.settle(A);
    one.type('withdrawal:a:1', 'k', { amount: '900' });
    for (const store of [one.session, phone]) {
      store.fill();
      store.silent = silent;
    }
    await one.lose('k');
    expect((await import('./screen-files')).pageHoldsWork()).toBe(true);
    expect(one.sent.keyMayBeRecorded('k')).toBe(true);
  });

  it('a new tab with no room for a draft leaves it where it is, with its mark, for a later start', async () => {
    const one = await openTab();
    await one.settle(A);
    one.type('withdrawal:a:1', 'k', { note: 'x'.repeat(300) });
    await one.lose('k');
    one.close();
    const small = new Store();
    small.room = 200;
    small.silent = silent;
    const two = await openTab(small);
    await two.settle(A);
    expect(two.keys()).toEqual([]);
    expect(two.work.saveWithoutAnswer(A)).toBe(true);
    two.close();
    const three = await openTab();
    await three.settle(A);
    expect(three.keys()).toEqual(['k']);
    expect(three.sent.keyMayBeRecorded('k')).toBe(true);
  });
});

describe('a browser with no locks', () => {
  it('is as before: this tab only, nothing beside it on the phone, and nothing to wait for', async () => {
    const one = await openTab(new Store(), false);
    await one.settle(A);
    one.type('expense:a:1', 'k', { amount: '500' });
    await one.lose('k');
    expect(phone.map.size).toBe(0);
    expect(one.sent.somethingUnanswered()).toBe(true);
    expect(await one.work.draftWouldBeLost()).toBe(true);
    expect(one.work.saveWithoutAnswer(A)).toBe(false);
  });
});

describe('the age of a save without an answer', () => {
  const T0 = Date.parse('2026-12-01T08:00:00Z');
  const DAY = 24 * HOUR;
  /** Sent at T0 of the server, in a tab that closed; opened again when the server says `later`, on a phone whose clock says `phoneSays`. */
  async function later(after: number, phoneSays: number, heardFirst = true) {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    const one = await openTab();
    await one.settle(A);
    if (heardFirst) hear(one, T0);
    one.type('withdrawal:a:1', 'k', { amount: '900' });
    await one.lose('k');
    one.close();
    vi.setSystemTime(phoneSays);
    const two = await openTab();
    await two.settle(A);
    hear(two, T0 + after);
    const send = vi.fn(answered(201));
    const answer = (await two.sent.markSent('k', send)) as { error?: { detail?: string } };
    return { two, sends: send.mock.calls.length, says: answer.error?.detail };
  }

  it('under 6 days it is sent again, under its key', async () => {
    expect(await later(6 * DAY - HOUR, T0 + 6 * DAY - HOUR)).toMatchObject({ sends: 1, says: undefined });
  });
  it('from 6 days on it is not sent any more, and the form says to check', async () => {
    // A second over: the mark is written some milliseconds after T0 by the clock of the page, which runs on.
    const { two, sends, says } = await later(6 * DAY + 1000, T0 + 6 * DAY + 1000);
    expect({ sends, says }).toEqual({ sends: 0, says: two.sent.SENT_EARLIER_WORDS });
    expect(two.sent.keyMayBeRecorded('k')).toBe(true);
  });
  it('a phone whose clock was put back does not make it younger', async () => {
    expect(await later(8 * DAY, T0 + DAY)).toMatchObject({ sends: 0 });
  });
  it('a phone whose clock was wrong when it was sent changes nothing', async () => {
    vi.setSystemTime(T0 + 300 * DAY);
    expect(await later(DAY, T0 + DAY)).toMatchObject({ sends: 1 });
  });
  it('one sent before the server was ever heard counts as too old in another tab', async () => {
    expect(await later(HOUR, T0 + HOUR, false)).toMatchObject({ sends: 0 });
  });
  it('in a page left open it is counted there too, and the clock of the phone moved back stops nothing', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] });
    vi.setSystemTime(T0);
    const one = await openTab();
    await one.settle(A);
    hear(one, T0);
    one.type('withdrawal:a:1', 'k', { amount: '900' });
    await one.lose('k');
    vi.advanceTimersByTime(7 * DAY);
    vi.setSystemTime(T0);
    expect(one.sent.sentTooLongAgo('k')).toBe(true);
  });
  it('with no time of the server it asks for it first, and without an answer it does not send', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    const one = await openTab();
    await one.settle(A);
    hear(one, T0);
    one.type('withdrawal:a:1', 'k', { amount: '900' });
    await one.lose('k');
    one.close();
    const two = await openTab();
    await two.settle(A);
    const send = vi.fn(answered(201));
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('no network'); }));
    await two.sent.markSent('k', send);
    expect(send).not.toHaveBeenCalled();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 200, headers: { Date: new Date(T0 + HOUR).toUTCString() } })));
    await two.sent.markSent('k', send);
    expect(send).toHaveBeenCalledTimes(1);
  });
  // The clock of the phone is put right in the page that sends (the review of #1761).
  it.each([['30 days behind and put forward', -30 * DAY], ['30 days ahead and put back', 30 * DAY]])('a phone that was %s: the save is not sent again from 6 days on', async (_how, wrong) => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] });
    vi.setSystemTime(T0 + wrong);
    const one = await openTab();
    await one.settle(A);
    hear(one, T0);
    vi.setSystemTime(T0);
    one.type('withdrawal:a:1', 'k', { amount: '900' });
    await one.lose('k');
    expect(Number(one.session.getItem('bms-key-sent:k'))).toBeLessThanOrEqual(T0);
    one.close();
    for (const days of [5, 6.5, 8, 20, 29]) {
      vi.setSystemTime(T0 + days * DAY);
      const again = await openTab(one.session);
      hear(again, T0 + days * DAY);
      await again.settle(A);
      expect([days, again.sent.sentTooLongAgo('k')]).toEqual([days, days > 6]);
      again.close();
    }
  });
  it('in one page: put forward it is asked about and goes, and a later answer of the server puts the time right', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] });
    vi.setSystemTime(T0 - 30 * DAY);
    const one = await openTab();
    await one.settle(A);
    hear(one, T0);
    one.type('withdrawal:a:1', 'k', { amount: '900' });
    await one.lose('k');
    vi.setSystemTime(T0);
    expect(one.sent.sentTooLongAgo('k')).toBe(true);
    const send = vi.fn(answered(503));
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 200, headers: { Date: new Date(T0 + 1000).toUTCString() } })));
    await one.sent.markSent('k', send);
    expect(send).toHaveBeenCalledTimes(1);
    expect(one.sent.sentTooLongAgo('k')).toBe(false);
  });
  it('a page that slept 8 days on a phone whose clock was put back 5: it asks the server, and is not sent', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] });
    vi.setSystemTime(T0);
    const one = await openTab();
    await one.settle(A);
    hear(one, T0);
    one.type('withdrawal:a:1', 'k', { amount: '900' });
    await one.lose('k');
    vi.setSystemTime(T0 + 3 * DAY);
    const send = vi.fn(answered(201));
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('no network'); }));
    await one.sent.markSent('k', send);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 200, headers: { Date: new Date(T0 + 8 * DAY).toUTCString() } })));
    await one.sent.markSent('k', send);
    expect(send).not.toHaveBeenCalled();
  });
  it('a mark in the future counts as too old', async () => {
    const one = await openTab();
    await one.settle(A);
    hear(one, T0);
    one.type('withdrawal:a:1', 'k', { amount: '900' });
    one.session.map.set('bms-key-sent:k', String(T0 + 30 * DAY));
    expect(one.sent.sentTooLongAgo('k')).toBe(true);
  });
  it('one sent before the server was heard is not sent again once its page is gone, also by the same tab', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    const one = await openTab();
    await one.settle(A);
    one.type('withdrawal:a:1', 'k', { amount: '900' });
    await one.lose('k');
    one.close();
    const again = await openTab(one.session);
    hear(again, T0 + HOUR);
    await again.settle(A);
    const send = vi.fn(answered(201));
    const answer = (await again.sent.markSent('k', send)) as { error?: { detail?: string } };
    expect(send).not.toHaveBeenCalled();
    expect(answer.error?.detail).toBe(again.sent.SENT_EARLIER_WORDS);
    // That the server calls the key used makes it no younger.
    again.sent.keyIsRecorded('k');
    expect(again.sent.sentTooLongAgo('k')).toBe(true);
  });

  it('a sale goes again however old: the server knows it by its own number', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    const one = await openTab();
    await one.settle(A);
    hear(one, T0);
    one.type('sale:a:1', 'k', { sent: {} });
    await one.lose('k');
    hear(one, T0 + 9 * DAY);
    const send = vi.fn(answered(201));
    await one.sent.markSent('k', send);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('is one sentence of at most 90 characters', async () => {
    const { sent } = await openTab();
    expect(sent.SENT_EARLIER_WORDS.length).toBeLessThanOrEqual(90);
  });
});

describe('how long a save without an answer is kept', () => {
  const T0 = Date.parse('2026-12-01T08:00:00Z');
  const DAY = 24 * HOUR;
  /** Sent at T0 from three forms, in a tab that closed. */
  async function sent() {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] });
    vi.setSystemTime(T0);
    const one = await openTab();
    await one.settle(A);
    hear(one, T0);
    one.type('withdrawal:a:1', 'k', { purpose: 'Test Person 01' });
    one.type('platform-payment:t1', 'k2', { note: 'Test Person 02' });
    one.type('add-many:a', 'k3', { rows: ['Test Item 03'], listKey: 'k-list' });
    one.type('sale:a:1', 'k4', { buyer: 'Test Person 04' });
    for (const key of ['k', 'pay-k2', 'k-list', 'k4']) await one.lose(key);
    one.sent.keepSent('k', {}, { purpose: 'Test Person 01' });
    one.close();
    return one;
  }
  async function openAt(at: number, person = A, session?: Store) {
    vi.setSystemTime(at);
    const tab = await openTab(session);
    hear(tab, at);
    await tab.settle(person);
    return tab;
  }
  const all = (session: Store) => [...phone.map, ...session.map].join();

  it.each(['a new tab', 'the same tab'])('for 6 days with what was typed; then, in %s, only the form, the key and when, and the form says to check', async (which) => {
    const one = await sent();
    const session = which === 'the same tab' ? one.session : undefined;
    const before = await openAt(T0 + 6 * DAY - HOUR, A, session);
    expect(all(before.session)).toContain('Test Person 01');
    before.close();
    const after = await openAt(T0 + 6 * DAY + 1000, A, session);
    expect(all(after.session)).not.toContain('Test ');
    expect(after.keys().sort()).toEqual(['k', 'k-list', 'k2', 'k4']);
    expect(after.session.getItem('bms-key-sent:k')).toBe(String(-T0));
    for (const key of ['k', 'pay-k2', 'k-list', 'k4']) {
      const send = vi.fn(answered(201));
      const answer = (await after.sent.markSent(key, send)) as { error?: { detail?: string } };
      expect([key, send.mock.calls.length, answer.error?.detail]).toEqual([key, 0, after.sent.SENT_EARLIER_WORDS]);
    }
    // The form is free, with a key of its own, and beside it stands the note. Work in the form is not a note, nor the other way round.
    const { loadDraft, draftInProgress } = await import('../areas/staff/retail/idempotency');
    const form = loadDraft(after.work.tabWork, 'withdrawal:a:1', { purpose: '' });
    expect(form.draft).toEqual({ purpose: '' });
    expect(form.key).not.toBe('k');
    expect(after.work.sentEarlierFrom('withdrawal:a:1')).toEqual([{ key: 'k', name: 'sent-earlier:k:withdrawal:a:1', form: 'withdrawal:a:1' }]);
    expect(after.work.sentEarlierFrom('platform-payment:t1').map((n) => n.key)).toEqual(['pay-k2']);
    expect(after.work.sentEarlierFrom('add-many:a').map((n) => n.key)).toEqual(['k-list']);
    expect(draftInProgress('withdrawal:a:1', after.work.tabWork)).toBe(false);
    after.close();
    const later = await openAt(T0 + 9 * DAY, A, after.session);
    expect(later.work.sentEarlierFrom('withdrawal:a:1')).toHaveLength(1);
    // One of them is answered after all, as by the outbox: its note goes with its mark, and only its own.
    expect([...later.session.map.keys()].join()).toContain('sent-earlier:k:');
    later.work.tabWork.removeItem('bms-key-sent:k');
    expect(later.work.sentEarlierFrom('withdrawal:a:1')).toEqual([]);
    expect([...later.session.map.keys()].join()).not.toContain('sent-earlier:k:');
    expect(later.work.sentEarlierFrom('platform-payment:t1')).toHaveLength(1);
  });

  it('until day 30, also when another person opens the app meanwhile, who finds nothing of it', async () => {
    await sent();
    const other = await openAt(T0 + 7 * DAY, B);
    expect(all(other.session)).not.toContain('Test ');
    expect(other.keys()).toEqual([]);
    other.close();
    const back = await openAt(T0 + 29 * DAY);
    expect(back.keys()).toHaveLength(4);
    back.close();
    const late = await openAt(T0 + 30 * DAY);
    expect(late.keys()).toEqual([]);
    expect(late.sent.somethingUnanswered()).toBe(false);
  });

  it('and with no answer of the server yet, a wrong clock of the phone does not make it forgotten', async () => {
    await sent();
    vi.setSystemTime(T0 + 300 * DAY);
    const tab = await openTab();
    await tab.settle(A);
    expect(tab.sent.keyMayBeRecorded('k')).toBe(true);
  });

  // The review of #1761: no clock of the phone decides, and nothing goes before the server is heard.
  it.each([-400, -40, 40])('one made before the server was heard, on a phone whose clock was %s days wrong and is then put right: its 30 days begin when it is', async (wrong) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0 + wrong * DAY);
    const one = await openTab();
    await one.settle(A);
    one.type('withdrawal:a:1', 'k', { purpose: 'Test Person 01' });
    await one.lose('k');
    one.close();
    const soon = await openAt(T0 + 10 * 60_000);
    expect(soon.draft('withdrawal:a:1')).toEqual({ key: 'k', draft: { purpose: 'Test Person 01' } });
    expect(soon.sent.sentTooLongAgo('k')).toBe(true);
    soon.close();
    const after = await openAt(T0 + 29 * DAY);
    expect(all(after.session)).not.toContain('Test ');
    expect(after.work.sentEarlierFrom('withdrawal:a:1').map((n) => n.key)).toEqual(['k']);
    after.close();
    expect((await openAt(T0 + 31 * DAY)).keys()).toEqual([]);
  });

  it.each([['back 10 minutes', -10 * 60_000], ['forward 30 days', 30 * DAY]])('opened with no internet after the clock was put %s: what was typed a minute ago is there, sent or not', async (_how, moved) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    const one = await openTab();
    hear(one, T0);
    await one.settle(A);
    one.type('expense:a:1', 'k-typed', { note: 'Test Person 01' });
    one.type('withdrawal:a:1', 'k-lost', { note: 'Test Person 02' });
    await one.lose('k-lost');
    one.close();
    vi.setSystemTime(T0 + 60_000 + moved);
    const two = await openTab();
    await two.settle(A);
    expect(two.draft('expense:a:1')?.draft).toEqual({ note: 'Test Person 01' });
    expect(two.draft('withdrawal:a:1')?.draft).toEqual({ note: 'Test Person 02' });
    two.close();
    // The next start at which the server is heard decides, by its clock.
    const three = await openAt(T0 + 25 * HOUR);
    expect(three.keys()).toEqual(['k-lost']);
  });

  it('begins nothing while a clock of the phone is in doubt: a draft typed then is not days old at the next start', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] });
    vi.setSystemTime(T0);
    const one = await openTab();
    hear(one, T0);
    await one.settle(A);
    vi.setSystemTime(T0 - 30 * DAY);
    vi.advanceTimersByTime(3 * HOUR);
    vi.setSystemTime(T0 + 40 * DAY);
    one.type('expense:a:1', 'k', { amount: '5' });
    expect(JSON.parse(phone.getItem([...phone.map.keys()].find((k) => k.startsWith('bms-tab-work:'))!)!).items[0].at).toBeUndefined();
    one.close();
    expect((await openAt(T0 + 41 * DAY)).keys()).toEqual(['k']);
  });

  it('a second save of the same form that gets no answer leaves the first one its note', async () => {
    const one = await openAt(T0);
    one.type('withdrawal:a:1', 'k', { note: 'Test Person 01' });
    await one.lose('k');
    one.close();
    const two = await openAt(T0 + 7 * DAY);
    two.type('withdrawal:a:1', 'k-next', { note: 'Test Person 02' });
    await two.lose('k-next');
    two.close();
    const three = await openAt(T0 + 14 * DAY);
    expect(three.work.sentEarlierFrom('withdrawal:a:1').map((n) => n.key).sort()).toEqual(['k', 'k-next']);
  });

  it('counted from when it was sent, not from when its draft was begun', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    const one = await openTab();
    hear(one, T0);
    await one.settle(A);
    one.type('withdrawal:a:1', 'k', { note: 'Test Person 01' });
    vi.setSystemTime(T0 + 5 * DAY);
    hear(one, T0 + 5 * DAY);
    await one.lose('k');
    one.close();
    expect(all((await openAt(T0 + 10 * DAY)).session)).toContain('Test Person 01');
  });

  it('a draft that was never sent stays in its own tab as long as that lives, and no other tab gets it after a day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    const one = await openTab();
    hear(one, T0);
    await one.settle(A);
    one.type('expense:a:1', 'k', { amount: '5' });
    one.close();
    const woken = await openAt(T0 + 3 * DAY, A, one.session);
    expect(woken.keys()).toEqual(['k']);
    woken.close();
    expect((await openAt(T0 + 3 * DAY)).keys()).toEqual([]);
  });

  it('with no room for it in the tab of another person, nothing that was typed is left there', async () => {
    const one = await openTab();
    await one.settle(A);
    phone.room = 0;
    one.type('platform-payment:t1', 'k', { note: 'Test Person 01' });
    one.type('expense:a:1', 'k-typed', { note: 'Test Person 02' });
    await one.lose('k');
    one.close();
    const next = await openTab(one.session);
    await next.settle(B);
    expect(all(next.session)).not.toContain('Test ');
  });
});

it('a form cleared by the person leaves no mark behind, also of a key made from its own', async () => {
  const one = await openTab();
  await one.settle(A);
  one.type('platform-payment:t1', 'k1', { amount: '500' });
  await one.lose('pay-k1');
  expect(one.work.sentFromDraft('platform-payment:t1')).toEqual(['pay-k1']);
  one.sent.forgetKey('pay-k1');
  expect(one.sent.somethingUnanswered()).toBe(false);
  expect(one.work.saveWithoutAnswer(A)).toBe(false);
});

describe('a start that takes longer than 3 seconds', () => {
  const T0 = Date.parse('2026-12-01T08:00:00Z');
  const DAY = 24 * HOUR;
  /** The tab of `session` opens `days` after T0 in a browser that takes 3.3 seconds for each lock; its forms are open after 3. */
  async function slowly(days: number, session?: Store) {
    vi.setSystemTime(T0 + days * DAY);
    const tab = await openTab(session);
    hear(tab, T0 + days * DAY);
    locks.slow = 3300;
    const forms = tab.settle(A);
    await vi.advanceTimersByTimeAsync(3000);
    await forms;
    const opened = [...tab.session.map].filter(([k]) => k !== 'bms-tab');
    await vi.advanceTimersByTimeAsync(30_000);
    locks.slow = 0;
    tab.use();
    return { tab, opened, now: [...tab.session.map].filter(([k]) => k !== 'bms-tab') };
  }
  async function left() {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(T0);
    const one = await openTab();
    hear(one, T0);
    await one.settle(A);
    one.type('withdrawal:a:1', 'k', { note: 'Test Person 01' });
    await one.lose('k');
    one.close();
    return one;
  }

  it('changes nothing under the open forms: not what this tab holds, though it is over 6 days old', async () => {
    const one = await left();
    const { opened, now, tab } = await slowly(7, one.session);
    expect(tab.draft('withdrawal:a:1')?.draft).toEqual({ note: 'Test Person 01' });
    expect(now).toEqual(opened);
  });

  it('nor what another tab took over meanwhile: the form stays open with its draft', async () => {
    const one = await left();
    const asleep = new Store();
    asleep.map = new Map(one.session.map);
    vi.setSystemTime(T0 + HOUR);
    const two = await openTab();
    hear(two, T0 + HOUR);
    await two.settle(A);
    expect(two.keys()).toEqual(['k']);
    const { opened, now, tab } = await slowly(1, asleep);
    expect(tab.keys()).toEqual(['k']);
    expect(now).toEqual(opened);
  });

  it('and brings nothing in: what a closed tab left waits for the next start', async () => {
    await left();
    const { tab } = await slowly(1);
    expect(tab.keys()).toEqual([]);
    tab.close();
    const next = await openTab();
    await next.settle(A);
    expect(next.keys()).toEqual(['k']);
  });
});

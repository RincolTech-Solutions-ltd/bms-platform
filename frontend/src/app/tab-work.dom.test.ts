// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

/** The browser's locks: one holder for each name, the others wait in turn; a tab that ends gives back all it holds and asks nothing more. */
class Locks {
  held = new Map<string, { tab: number; free: () => void }>();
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
      request: (name: string, options: { ifAvailable?: boolean; signal?: AbortSignal }, run: (lock: unknown) => unknown) => {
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

async function openTab(session = new Store(), withLocks = true) {
  const id = ++tabs;
  const own = withLocks ? locks.of(id) : undefined;
  const use = () => {
    vi.stubGlobal('sessionStorage', session);
    vi.stubGlobal('localStorage', phone);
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

const answered = (status: number, code?: string) => async () => ({ response: new Response(null, { status }), ...(code ? { error: { code } } : {}) });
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
    one.type('expense:a:1', 'k-typed', { amount: '500' });
    one.type('withdrawal:a:1', 'k-lost', { amount: '900' });
    await one.lose('k-lost');
    one.close();
    vi.setSystemTime(Date.now() + 25 * HOUR);
    const two = await openTab();
    await two.settle(A);
    expect(two.keys()).toEqual(['k-lost']);
    vi.useRealTimers();
  });

  it('keeps the first hour of a draft over a page load, so typing on never makes it last longer', async () => {
    const start = Date.now();
    const one = await openTab();
    await one.settle(A);
    one.type('expense:a:1', 'k', { amount: '5' });
    one.close();
    vi.setSystemTime(start + 20 * HOUR);
    const again = await openTab(one.session);
    await again.settle(A);
    again.type('expense:a:1', 'k', { amount: '55' });
    again.close();
    vi.setSystemTime(start + 25 * HOUR);
    const two = await openTab();
    await two.settle(A);
    expect(two.keys()).toEqual([]);
  });
});

it('a draft handed from tab to tab is as old as it was', async () => {
  const start = Date.now();
  const one = await openTab();
  await one.settle(A);
  one.type('expense:a:1', 'k', { amount: '5' });
  one.close();
  vi.setSystemTime(start + 20 * HOUR);
  const two = await openTab();
  await two.settle(A);
  expect(two.keys()).toEqual(['k']);
  two.close();
  vi.setSystemTime(start + 25 * HOUR);
  const three = await openTab();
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
    const { two, sends, says } = await later(6 * DAY, T0 + 6 * DAY);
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

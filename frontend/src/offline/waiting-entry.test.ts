import { describe, expect, it, vi } from 'vitest';
import { neverSent, provisionalNumber, usedBy, type OutboxEntry, type OutboxItem } from './outbox';
import { memoryStore, type OfflineStore } from './store';
import { SyncEngine, type Answer, type SyncDeps } from './sync-engine';

// Issue #1741: an entry that was certainly never sent is corrected or taken off the phone before it goes; one that may have gone never is. The engine and
// its store, with one tab and with two on the same phone. The server is a stand-in that records what it is sent. Every name and figure is invented.

const SCOPE = 'test.example|u1';
const START = Date.parse('2026-10-22T08:00:00Z');

function entry(id: string, minutes: number, patch: Partial<OutboxItem> = {}, of: Partial<OutboxEntry> = {}): OutboxItem {
  return {
    id, scope: SCOPE, key: id, entry: { kind: 'expense', path: '/api/v1/retail/expenses', body: { amount_minor: 500 }, words: 'Expense, Test', ...of },
    occurredAt: new Date(START + minutes * 60_000).toISOString(), branchId: 'b1', branchName: 'Test Branch A', totalMinor: 500, lines: [], provisionalNo: provisionalNumber(id),
    state: 'queued', attempts: 0, nextAttemptAt: 0, ...patch,
  };
}
const newItem = (id: string, minutes: number, name = 'Test Soap') =>
  entry(id, minutes, {}, { kind: 'item', path: '/api/v1/retail/products', body: { description: name, client_ref: id }, words: `New item, ${name}` });
const sale = (id: string, minutes: number, product: string, patch: Partial<OutboxItem> = {}): OutboxItem => ({
  ...entry(id, minutes), entry: undefined, method: 'cash', request: { payment_method: 'cash', lines: [{ product_id: product, qty: '1' }], client_sale_id: id } as OutboxItem['request'], ...patch,
});

const saved = (i: OutboxItem): Answer => ({ status: 201, body: { id: `made-${i.id}` } });
function tab(store: OfflineStore, send: (item: OutboxItem) => Promise<Answer>, extra: Partial<SyncDeps> = {}) {
  let now = START;
  const sent: { id: string; body: unknown }[] = [];
  const engine = new SyncEngine({
    store, scope: SCOPE,
    send: async (i) => {
      sent.push({ id: i.id, body: i.entry?.body ?? i.request });
      return send(i);
    },
    refreshSession: async () => false, report: async (i) => ({ id: `f-${i.id}`, client_sale_id: i.id, status: 'open' as const }), decisions: async () => [],
    now: () => now, later: () => () => {}, ...extra,
  });
  return { engine, sent, tick: (ms: number) => (now += ms), item: (id: string) => engine.snapshot().items.find((i) => i.id === id) };
}

describe('a waiting entry that was never sent', () => {
  it('is taken off the phone to be fixed or discarded, leaves its sign, and never goes', async () => {
    const store = memoryStore();
    const { engine, sent } = tab(store, async (i) => saved(i));
    await engine.queue(entry('a', 1));
    await engine.queue(entry('b', 2));
    expect((await engine.takeBack('a', 'fixed'))?.entry?.body).toEqual({ amount_minor: 500 });
    expect((await engine.takeBack('b', 'discarded'))?.id).toBe('b');
    expect(engine.snapshot()).toMatchObject({ items: [], settled: { a: 'fixed', b: 'discarded' } });
    await engine.syncNow();
    expect(sent).toEqual([]);
    // A form of another tab that still has its key cannot put it back.
    expect(await engine.queue(entry('a', 1))).toBe(false);
    expect(await store.outbox(SCOPE)).toEqual([]);
  });

  it('still may be, after tries with no network at all: nothing left the phone', async () => {
    let none = true;
    const { engine, item, tick } = tab(memoryStore(), async () => { throw new TypeError('Failed to fetch'); }, { noNetwork: () => none });
    await engine.queue(entry('a', 1));
    await engine.syncNow();
    tick(60_000);
    await engine.syncNow();
    expect(item('a')).toMatchObject({ state: 'queued', attempts: 2 });
    expect(neverSent(item('a')!)).toBe(true);
    // Then one with a network and no answer: from now on nobody knows.
    none = false;
    await engine.syncNow();
    expect(neverSent(item('a')!)).toBe(false);
    none = true;
    await engine.syncNow();
    expect(await engine.takeBack('a', 'discarded')).toBeUndefined();
    expect(item('a')?.state).toBe('queued');
  });

  it('counts a try as sent when the network came while it was made', async () => {
    let none = true;
    const { engine, item } = tab(memoryStore(), async () => { none = false; throw new TypeError('Failed to fetch'); }, { noNetwork: () => none });
    await engine.queue(entry('a', 1));
    await engine.syncNow();
    expect(item('a')).toMatchObject({ lost: true });
    expect(await engine.takeBack('a', 'fixed')).toBeUndefined();
  });

  it('is changed where it stands when it is a new item, and goes as it is then, before the sale of it', async () => {
    const { engine, sent, item } = tab(memoryStore(), async (i) => saved(i));
    await engine.queue(newItem('soap', 1));
    await engine.queue(sale('s', 2, 'soap'));
    expect(await engine.amendNewItem('soap', { body: { description: 'Test Soap 2' }, words: 'New item, Test Soap 2' })).toBe(true);
    // It waits for its turn, as before: with no internet nothing is tried now.
    expect(sent).toEqual([]);
    expect(neverSent(item('soap')!)).toBe(true);
    await engine.syncNow();
    expect(sent.map((s) => s.id)).toEqual(['soap', 's']);
    expect(sent[0]?.body).toEqual({ description: 'Test Soap 2', client_ref: 'soap' });
  });

  it('stays while something on the phone names it, whose sale the server would refuse', async () => {
    const { engine, item } = tab(memoryStore(), async (i) => saved(i));
    await engine.queue(newItem('soap', 1));
    await engine.queue(sale('s', 2, 'soap'));
    expect(usedBy(item('soap')!, engine.snapshot().items).map((i) => i.id)).toEqual(['s']);
    expect(await engine.takeBack('soap', 'discarded')).toBeUndefined();
    expect(engine.snapshot().items.map((i) => i.id)).toEqual(['soap', 's']);
  });

  it('stays although this tab does not know yet of the sale that another tab made of it', async () => {
    const store = memoryStore();
    const [one, two] = [tab(store, async (i) => saved(i)), tab(store, async (i) => saved(i))];
    await one.engine.queue(newItem('soap', 1));
    await two.engine.queue(sale('s', 2, 'soap'));
    expect(await one.engine.takeBack('soap', 'discarded')).toBeUndefined();
    expect((await store.outbox(SCOPE)).map((i) => i.id).sort()).toEqual(['s', 'soap']);
  });

  it('leaves a sign under its temporary id too, so nothing that names it is kept later', async () => {
    const { engine } = tab(memoryStore(), async (i) => saved(i));
    await engine.queue({ ...newItem('soap', 1), entry: { ...newItem('soap', 1).entry!, body: { description: 'Test Soap', client_ref: 'ref-soap' } } });
    await engine.takeBack('soap', 'discarded');
    expect(engine.snapshot().settled).toEqual({ soap: 'discarded', 'ref-soap': 'discarded' });
  });
});

describe('what may have reached the server is never changed or taken off', () => {
  it.each([
    ['a try had no answer', { attempts: 1, lost: true, error: { message: 'No connection to the server.' } }],
    ['a try of which an older version kept no more than the count', { attempts: 1, error: { message: 'No connection to the server.' } }],
    ['the server answered without taking it', { attempts: 1, serverTries: 1, error: { message: 'The server could not take it just now.' } }],
    ['it is on its way', { state: 'sending' as const }],
    ['its form sent it', { formUntil: START + 5_000 }],
    ['it is held for its maker', { state: 'held' as const }],
    ['it is sent', { state: 'sent' as const, sentAt: START }],
  ])('%s', async (_, patch) => {
    const store = memoryStore();
    const { engine } = tab(store, async (i) => saved(i));
    await store.putItem({ ...newItem('a', 1), ...patch });
    await engine.load();
    const before = await store.outbox(SCOPE);
    expect(await engine.takeBack('a', 'fixed')).toBeUndefined();
    expect(await engine.takeBack('a', 'discarded')).toBeUndefined();
    expect(await engine.amendNewItem('a', { body: { description: 'Other' }, words: 'Other' })).toBe(false);
    expect(await store.outbox(SCOPE)).toEqual(before);
    expect(await store.settled(SCOPE)).toEqual({});
  });

  it('one sent from a form online first, and left to the outbox', async () => {
    const { engine, item } = tab(memoryStore(), async (i) => saved(i));
    await engine.hold(entry('a', 1), 8_000);
    expect(await engine.takeBack('a', 'discarded')).toBeUndefined();
    await engine.formUnanswered('a');
    expect(item('a')?.formUntil).toBeUndefined();
    expect(await engine.takeBack('a', 'discarded')).toBeUndefined();
  });

  it('one whose form ended with the app, also when an older version kept it', async () => {
    const store = memoryStore();
    await store.putItem(entry('a', 1, { formUntil: START - 60_000 }));
    const { engine } = tab(store, async (i) => saved(i));
    await engine.load();
    expect(await engine.takeBack('a', 'fixed')).toBeUndefined();
  });

  it('one that was refused and is sent again: its tries count from none, and it is not new', async () => {
    let go: () => void = () => {};
    const { engine, item } = tab(memoryStore(), async () => ({ status: 422, body: { code: 'validation_failed', detail: 'Check the amount.' } }), {
      exclusive: async (fn) => { await new Promise<void>((r) => (go = r)); await fn(); return true; },
    });
    await engine.queue(entry('a', 1, { state: 'failed', attempts: 1, refusals: 1, error: { message: 'Check the amount.' } }));
    const again = engine.sendAgain('a');
    await vi.waitFor(() => expect(item('a')).toMatchObject({ state: 'queued', attempts: 0 }));
    expect(await engine.takeBack('a', 'discarded')).toBeUndefined();
    go();
    await again;
  });

  it('a sale: only a manager discards one, whose money was taken', async () => {
    const { engine } = tab(memoryStore(), async (i) => saved(i));
    await engine.queue(sale('s', 1, 'p'));
    expect(neverSent(engine.snapshot().items[0]!)).toBe(true);
    expect(await engine.takeBack('s', 'discarded')).toBeUndefined();
    expect(engine.snapshot().items.map((i) => i.id)).toEqual(['s']);
  });
});

describe('fixed or discarded as it is sent', () => {
  it('too late: it is recorded once as it was, and that is said', async () => {
    let answer: (a: Answer) => void = () => {};
    const { engine, sent, item } = tab(memoryStore(), () => new Promise((r) => (answer = r)));
    await engine.queue(entry('a', 1));
    const run = engine.sync();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(await engine.takeBack('a', 'discarded')).toBeUndefined();
    answer({ status: 201, body: { id: 'made' } });
    await run;
    expect(item('a')?.state).toBe('sent');
    expect(sent).toHaveLength(1);
    expect(engine.snapshot().settled).toEqual({});
  });

  it('says that it was late when the list still showed it as waiting', async () => {
    const store = memoryStore();
    const [one, two] = [tab(store, async (i) => saved(i)), tab(store, async (i) => saved(i))];
    await one.engine.queue(newItem('a', 1));
    await two.engine.load();
    await two.engine.sync();
    expect(await one.engine.takeBack('a', 'fixed')).toBeUndefined();
    expect(one.engine.snapshot().notSent).toBe('late');
    expect(one.item('a')?.state).toBe('sent');
  });

  // The two meet at every step of each other: whichever is first, the entry is sent or taken off, never both and never neither.
  it.each(Array.from({ length: 24 }, (_, steps) => steps))('in another tab, %s steps after this one began to send', async (steps) => {
    const store = memoryStore();
    const slow: OfflineStore = { ...store };
    const [one, two] = [tab(slow, async (i) => saved(i)), tab(store, async (i) => saved(i))];
    await one.engine.queue(entry('a', 1));
    await two.engine.load();
    const run = one.engine.sync();
    for (let n = 0; n < steps; n++) await Promise.resolve();
    const back = await two.engine.takeBack('a', 'fixed');
    await run;
    expect([one.sent.length, back === undefined ? 0 : 1].sort()).toEqual([0, 1]);
    const left = await store.outbox(SCOPE);
    expect(left.map((i) => i.state)).toEqual(back ? [] : ['sent']);
  });

  it.each(Array.from({ length: 24 }, (_, steps) => steps))('changed in another tab %s steps after this one began to send: it goes changed, or the other tab is told', async (steps) => {
    const store = memoryStore();
    const [one, two] = [tab(store, async (i) => saved(i)), tab(store, async (i) => saved(i))];
    await one.engine.queue(newItem('soap', 1));
    await two.engine.load();
    const run = one.engine.syncNow();
    for (let n = 0; n < steps; n++) await Promise.resolve();
    const changed = await two.engine.amendNewItem('soap', { body: { description: 'Test Soap 2' }, words: 'New item, Test Soap 2' });
    await run;
    expect(one.sent).toHaveLength(1);
    expect(one.sent[0]?.body).toMatchObject({ description: changed ? 'Test Soap 2' : 'Test Soap' });
  });

  it('a tab that holds the old copy sends the one that was put right in another tab', async () => {
    const store = memoryStore();
    const [one, two] = [tab(store, async (i) => saved(i)), tab(store, async (i) => saved(i))];
    await one.engine.queue(newItem('soap', 1));
    await two.engine.load();
    await two.engine.amendNewItem('soap', { body: { description: 'Test Soap 2' }, words: 'New item, Test Soap 2' });
    await one.engine.syncNow();
    expect(one.sent.map((s) => s.body)).toEqual([{ description: 'Test Soap 2', client_ref: 'soap' }]);
  });
});

describe('a sale recorded first without its customer (issue #1803)', () => {
  const named = sale('s', 1, 'p', { request: { payment_method: 'cash', lines: [], client_sale_id: 's', customer_id: 'c1' } as unknown as OutboxItem['request'] });
  it.each([
    ['keeps that its customer is not on it', { id: 'made', sale_no: 'RS00000001' }, true],
    ['says nothing when it is', { id: 'made', sale_no: 'RS00000001', customer_id: 'c1' }, undefined],
  ])('%s', async (_, body, left) => {
    const { engine, item } = tab(memoryStore(), async () => ({ status: 201, body }));
    await engine.queue(named);
    await engine.sync();
    expect(item('s')?.state).toBe('sent');
    expect(item('s')?.noCustomer).toBe(left);
  });
});

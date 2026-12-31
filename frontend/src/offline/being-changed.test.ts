import { describe, expect, it } from 'vitest';
import { provisionalNumber, waiting, type EntryKind, type OutboxEntry, type OutboxItem } from './outbox';
import { memoryStore, type OfflineStore } from './store';
import { SyncEngine, type Answer } from './sync-engine';

// Review of #1806 (issue #1741): an entry that is being changed stays on the phone as it was, not sent, until its form saves the change in its place. And
// what names a record that another tab discarded is not kept, whatever this tab has read. Every name and figure is invented.

const SCOPE = 'test.example|u1';
const START = Date.parse('2026-10-22T08:00:00Z');
const at = (minutes: number) => new Date(START + minutes * 60_000).toISOString();

function entry(id: string, minutes: number, of: Partial<OutboxEntry> = {}, patch: Partial<OutboxItem> = {}): OutboxItem {
  return {
    id, scope: SCOPE, key: id, entry: { kind: 'expense', path: '/api/v1/retail/expenses', body: { amount_minor: 500 }, words: 'Expense, Test', ...of },
    occurredAt: at(minutes), branchId: 'b1', branchName: 'Test Branch A', totalMinor: 500, lines: [], provisionalNo: provisionalNumber(id),
    state: 'queued', attempts: 0, nextAttemptAt: 0, ...patch,
  };
}
const saleBody = (id: string, request: Record<string, unknown>, minutes = 2): OutboxItem => ({
  ...entry(id, minutes), entry: undefined, method: 'cash', lines: [{ description: 'Test Soap', qty: '1', unitPriceMinor: 5, totalMinor: 5 }],
  request: { payment_method: 'cash', client_sale_id: id, lines: [], ...request } as unknown as OutboxItem['request'],
});
const sale = (id: string, minutes: number, product: string) => saleBody(id, { lines: [{ product_id: product, qty: '1' }] }, minutes);

function tab(store: OfflineStore, clock = { now: START }) {
  const sent: { id: string; body: unknown }[] = [];
  const engine = new SyncEngine({
    store, scope: SCOPE,
    send: async (i): Promise<Answer> => {
      sent.push({ id: i.id, body: i.entry?.body ?? i.request });
      return { status: 201, body: { id: `made-${i.id}` } };
    },
    refreshSession: async () => false, report: async (i) => ({ id: `f-${i.id}`, client_sale_id: i.id, status: 'open' as const }), decisions: async () => [],
    now: () => clock.now, later: () => () => {},
  });
  return { engine, sent, ids: () => engine.snapshot().items.map((i) => i.id), item: (id: string) => engine.snapshot().items.find((i) => i.id === id) };
}
const left = async (store: OfflineStore) => (await store.outbox(SCOPE)).map((i) => i.id).sort();

describe('an entry that is being changed', () => {
  it('stays on the phone and is not sent, also after a day and when the app starts again, and what was made after it goes', async () => {
    const store = memoryStore();
    const clock = { now: START };
    const { engine, sent, item } = tab(store, clock);
    await engine.queue(entry('a', 1));
    await engine.queue(entry('b', 2));
    expect(await engine.change('a', 'form-1')).toBe(true);
    await engine.syncNow();
    expect(sent.map((s) => s.id)).toEqual(['b']);
    clock.now += 26 * 60 * 60_000;
    const later = tab(store, clock);
    await later.engine.load();
    await later.engine.syncNow();
    expect(later.sent).toEqual([]);
    expect(later.item('a')).toMatchObject({ state: 'queued', attempts: 0, entry: { body: { amount_minor: 500 } } });
    // It counts as one that waits, so a sign-out asks.
    expect(waiting(later.engine.snapshot().items).map((i) => i.id)).toEqual(['a']);
    expect(item('a')).toBeTruthy();
  });

  it('gives its place to the changed one in one step, once, and nothing of the first goes', async () => {
    const store = memoryStore();
    const { engine, sent, ids } = tab(store);
    await engine.queue(entry('a', 1));
    await engine.change('a', 'form-1');
    await engine.queue(entry('form-1', 1, { body: { amount_minor: 50 } }));
    expect(ids()).toEqual(['form-1']);
    expect(await store.settled(SCOPE)).toEqual({ a: { how: 'fixed' } });
    await engine.syncNow();
    expect(sent).toEqual([{ id: 'form-1', body: { amount_minor: 50 } }]);
    // Neither can come back.
    expect(await engine.queue(entry('a', 1))).toBe(false);
  });

  it('opened to be changed in two tabs, and saved in both: one of them is kept, the other finds it settled', async () => {
    const store = memoryStore();
    const [one, two] = [tab(store), tab(store)];
    await one.engine.queue(entry('a', 1));
    await two.engine.load();
    await one.engine.change('a', 'form-1');
    await two.engine.change('a', 'form-2');
    expect(await two.engine.queue(entry('form-2', 1, { body: { amount_minor: 60 } }))).toBe(true);
    expect(await one.engine.queue(entry('form-1', 1, { body: { amount_minor: 50 } }))).toBe(false);
    expect(await left(store)).toEqual(['form-2']);
    expect(one.engine.snapshot().settled).toMatchObject({ a: 'fixed', 'form-1': 'fixed' });
  });

  it('left as it was, goes as it was, and the form that had the change saves nothing under its key', async () => {
    const store = memoryStore();
    const { engine, sent } = tab(store);
    await engine.queue(entry('a', 1));
    await engine.change('a', 'form-1');
    expect(await engine.leaveAsItWas('a')).toBe(true);
    expect(engine.snapshot().settled).toEqual({ 'form-1': 'left' });
    expect(await engine.queue(entry('form-1', 1, { body: { amount_minor: 50 } }))).toBe(false);
    await engine.syncNow();
    expect(sent).toEqual([{ id: 'a', body: { amount_minor: 500 } }]);
  });

  it('discarded meanwhile, is not brought back by its form', async () => {
    const store = memoryStore();
    const { engine, sent } = tab(store);
    await engine.queue(entry('a', 1));
    await engine.change('a', 'form-1');
    expect((await engine.takeBack('a', 'discarded'))?.id).toBe('a');
    expect(await engine.queue(entry('form-1', 1))).toBe(false);
    await engine.syncNow();
    expect(sent).toEqual([]);
    expect(await left(store)).toEqual([]);
  });

  it('is not opened to be changed when it was sent, or is on its way', async () => {
    const store = memoryStore();
    const [one, two] = [tab(store), tab(store)];
    await one.engine.queue(entry('a', 1));
    await two.engine.load();
    await two.engine.sync();
    expect(await one.engine.change('a', 'form-1')).toBe(false);
    expect(one.engine.snapshot().notSent).toBe('late');
    expect(one.engine.snapshot()).toMatchObject({ notSentId: 'a' });
    expect(one.item('a')?.state).toBe('sent');
  });

  // Whichever of the two is first, the entry goes as it was, or it waits for the change: never both.
  it.each(Array.from({ length: 24 }, (_, steps) => steps))('opened in another tab %s steps after this one began to send', async (steps) => {
    const store = memoryStore();
    const [one, two] = [tab(store), tab(store)];
    await one.engine.queue(entry('a', 1));
    await two.engine.load();
    const run = one.engine.sync();
    for (let n = 0; n < steps; n++) await Promise.resolve();
    const began = await two.engine.change('a', 'form-1');
    await run;
    expect(one.sent).toHaveLength(began ? 0 : 1);
    expect((await store.outbox(SCOPE))[0]?.state).toBe(began ? 'queued' : 'sent');
  });

  it('a delivery changed after its goods were sold still goes before the sale', async () => {
    const { engine, sent } = tab(memoryStore());
    const delivery = (id: string, qty: string) => entry(id, 1, { kind: 'purchase', path: '/api/v1/retail/purchases', body: { lines: [{ product_id: 'p1', qty }] } });
    await engine.queue(delivery('d', '50'));
    await engine.queue(sale('s', 2, 'p1'));
    await engine.change('d', 'form-1');
    await engine.queue(delivery('form-1', '5'));
    await engine.syncNow();
    expect(sent.map((s) => s.id)).toEqual(['form-1', 's']);
  });

  it('a count being changed holds no later delivery back: it is counted again at its own time', async () => {
    const { engine, sent } = tab(memoryStore());
    const lines = [{ product_id: 'p1', counted_qty: '5' }];
    await engine.queue(entry('c', 1, { kind: 'stocktake', path: '/api/v1/retail/stocktakes', body: { lines } }));
    await engine.queue(entry('d', 2, { kind: 'purchase', path: '/api/v1/retail/purchases', body: { lines } }));
    await engine.change('c', 'form-1');
    await engine.syncNow();
    expect(sent.map((s) => s.id)).toEqual(['d']);
  });
});

/** A tab with the version before this one: it read the outbox, and later writes back the copy it holds in memory, as its engine does, which knows no mark. */
async function olderTab(store: OfflineStore) {
  const copies = await store.outbox(SCOPE);
  return async (id: string, state: OutboxItem['state']) => store.putItem({ ...copies.find((i) => i.id === id)!, state, ...(state === 'sent' ? { sentAt: START } : {}) });
}

describe('beside a tab with an older version, which sends its own copy and so wipes the mark', () => {
  it.each(['sending', 'sent'] as const)('the change is not kept as a new entry, and does not go from its form: the first one is %s', async (state) => {
    const store = memoryStore();
    const { engine, sent } = tab(store);
    await engine.queue(entry('a', 1));
    const writes = await olderTab(store);
    await engine.change('a', 'form-1');
    await writes('a', state);
    const changed = entry('form-1', 1, { body: { amount_minor: 50 } });
    await expect(engine.queue(changed)).rejects.toThrow();
    await expect(engine.hold(changed, 8_000)).rejects.toThrow();
    expect(await engine.settledAs('form-1')).toBe('went');
    expect(await left(store)).toEqual(['a']);
    await engine.syncNow();
    expect(sent.map((s) => s.id)).not.toContain('form-1');
  });

  it('one that it sent with the mark still on it, and with no answer, goes on under its own key, and the change is refused', async () => {
    const store = memoryStore();
    const { engine, sent } = tab(store);
    await engine.queue(entry('a', 1));
    await engine.change('a', 'form-1');
    const writes = await olderTab(store);
    await writes('a', 'sending');
    await engine.load();
    expect(await engine.settledAs('form-1')).toBe('went');
    await expect(engine.queue(entry('form-1', 1, { body: { amount_minor: 50 } }))).rejects.toThrow();
    await engine.syncNow();
    expect(sent).toEqual([{ id: 'a', body: { amount_minor: 500 } }]);
  });

  it('it is refused in a tab that starts later too, while a change whose mark is there is saved', async () => {
    const store = memoryStore();
    const { engine } = tab(store);
    await engine.queue(entry('a', 1));
    await engine.queue(entry('b', 2));
    const writes = await olderTab(store);
    await engine.change('a', 'form-1');
    await engine.change('b', 'form-2');
    await writes('a', 'sending');
    const next = tab(store);
    await next.engine.load();
    expect(await next.engine.settledAs('form-1')).toBe('went');
    expect(await next.engine.settledAs('form-2')).toBeUndefined();
    await expect(next.engine.queue(entry('form-1', 1))).rejects.toThrow();
    expect(await next.engine.queue(entry('form-2', 2))).toBe(true);
    expect(await left(store)).toEqual(['a', 'form-2']);
  });
});

it('a sale at a wholesale list goes although the delivery that makes the list is being changed, and that delivery is not discarded', async () => {
  const store = memoryStore();
  const { engine, sent } = tab(store);
  await engine.queue(entry('d', 1, { kind: 'purchase', path: '/api/v1/retail/purchases', body: { wholesale_list_ref: 'list-1' } }));
  await engine.change('d', 'form-1');
  // Its form had the price before.
  await engine.queue(saleBody('s', { price_list_id: 'list-1' }));
  expect(await engine.takeBack('d', 'discarded')).toBeUndefined();
  await engine.syncNow();
  expect(sent.map((s) => s.id)).toEqual(['s']);
});

const record = (kind: EntryKind, path: string, body: Record<string, unknown> = {}) => entry(`e-${kind}`, 1, { kind, path, body: { client_ref: 'ref-1', ...body } });
const names = (kind: EntryKind, path: string, body: Record<string, unknown>) => entry('later', 2, { kind, path, body });
/** Every kind of record that is made on the phone, and something that names it. */
const NAMED: [string, OutboxItem, OutboxItem][] = [
  ['item, in a sale', record('item', '/api/v1/retail/products'), sale('later', 2, 'ref-1')],
  ['item, in a delivery', record('item', '/api/v1/retail/products'), names('purchase', '/api/v1/retail/purchases', { lines: [{ product_id: 'ref-1' }] })],
  ['Quick add', record('quick-add', '/api/v1/retail/quick-add'), sale('later', 2, 'ref-1')],
  ['category', record('category', '/api/v1/retail/categories'), names('item', '/api/v1/retail/products', { client_ref: 'ref-2', category_id: 'ref-1' })],
  ['unit', record('unit', '/api/v1/retail/units'), names('item', '/api/v1/retail/products', { client_ref: 'ref-2', unit_id: 'ref-1' })],
  ['name', record('party', '/api/v1/retail/cash/parties'), names('expense', '/api/v1/retail/expenses', { party_id: 'ref-1' })],
  ['supplier', record('supplier', '/api/v1/retail/suppliers'), names('purchase', '/api/v1/retail/purchases', { supplier_id: 'ref-1' })],
  ['customer, in a sale', record('customer', '/api/v1/retail/customers'), saleBody('later', { customer_id: 'ref-1' })],
  ['customer, in a payment', record('customer', '/api/v1/retail/customers'), names('account-payment', '/api/v1/retail/customers/ref-1/payments', { amount_minor: 5 })],
  ['advance, in its repayment', record('advance', '/api/v1/retail/advances'), names('repayment', '/api/v1/retail/advances/ref-1/repayments', { amount_minor: 5 })],
  ['wholesale list of a delivery, in a sale', record('purchase', '/api/v1/retail/purchases', { client_ref: undefined, wholesale_list_ref: 'ref-1' }), saleBody('later', { price_list_id: 'ref-1' })],
];

describe('what names a record that was discarded', () => {
  it.each(NAMED)('a new %s, chosen in another tab before it was discarded, is not kept and not sent', async (_, made, later) => {
    const store = memoryStore();
    const [one, two] = [tab(store), tab(store)];
    await one.engine.queue(made);
    // The other tab has read the phone, and has it in its form.
    await two.engine.load();
    expect((await one.engine.takeBack(made.id, 'discarded'))?.id).toBe(made.id);
    await expect(two.engine.queue(later)).rejects.toThrow();
    // The same for one that would go from its form at once.
    await expect(two.engine.hold(later, 8_000)).rejects.toThrow();
    expect(await left(store)).toEqual([]);
    // It knows now, so its lists do not offer it again.
    expect(two.engine.snapshot().settled).toMatchObject({ 'ref-1': 'discarded' });
    await two.engine.syncNow();
    expect(two.sent).toEqual([]);
  });

  it.each(NAMED)('a new %s, saved first, keeps the record on the phone', async (_, made, later) => {
    const store = memoryStore();
    const [one, two] = [tab(store), tab(store)];
    await one.engine.queue(made);
    await two.engine.load();
    expect(await two.engine.queue(later)).toBe(true);
    expect(await one.engine.takeBack(made.id, 'discarded')).toBeUndefined();
    expect(await left(store)).toEqual([made.id, 'later'].sort());
  });

  it('a wholesale list that another delivery still makes is kept for the sale, and one made again later too', async () => {
    const store = memoryStore();
    const { engine } = tab(store);
    const delivery = (id: string, minutes: number) => entry(id, minutes, { kind: 'purchase', path: '/api/v1/retail/purchases', body: { wholesale_list_ref: 'list-1' } });
    await engine.queue(delivery('d1', 1));
    await engine.queue(delivery('d2', 2));
    await engine.takeBack('d1', 'discarded');
    expect(await engine.queue(saleBody('s1', { price_list_id: 'list-1' }, 3))).toBe(true);
    const other = tab(memoryStore());
    await other.engine.queue(delivery('d1', 1));
    await other.engine.takeBack('d1', 'discarded');
    expect(await other.engine.queue(delivery('d3', 2))).toBe(true);
    expect(await other.engine.queue(saleBody('s1', { price_list_id: 'list-1' }, 3))).toBe(true);
  });
});

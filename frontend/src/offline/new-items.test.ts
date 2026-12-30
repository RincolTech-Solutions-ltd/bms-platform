import { describe, expect, it, vi } from 'vitest';
import type { Product } from '../api/retail';
import type { components } from '../api/schema';
import { newItemsOf, withNewItems } from './catalogue';
import { minorText } from './entry-state';
import { offlineEntry } from './entries';
import { applyOutcome, classifyEntry, inOrder, mayBeRecorded, RECORD_KINDS, newItemRef, nextToSend, provisionalNumber, sendable, waiting, waitsOn, waitsOnWords, type OutboxItem } from './outbox';
import { memoryStore, type Catalogue } from './store';
import { SyncEngine, type Answer, type Decision, type SyncDeps } from './sync-engine';

// A new item added on the phone with no network (issue #1055, ADR-151; FR-RET-111, NFR-OFF-13): it has a temporary id, shows at
// once in the lists saved on the phone, and goes before the sales and deliveries that use it, which carry that id; one that
// waits on it never holds up the rest, says which item it waits for, and goes once that item is sent. Fabricated names and
// amounts.

const SCOPE = 'test.example|u1';
const T0 = Date.parse('2026-12-07T08:00:00Z');
const REF = '00000000-0000-4000-8000-000000001055';

function shown(id = REF, name = 'Test Offline Soap'): Product {
  return { id, code: 'New item', description: name, category_id: 'c1', unit_id: 'u1', sell_minor: 1500, cost_minor: 1000, active: true, qty: '0', version: 1 };
}

/** The new item as Add it here keeps it, made `minutes` after T0. */
function newItem(minutes: number, ref = REF, name = 'Test Offline Soap'): OutboxItem {
  return offlineEntry({
    kind: 'item',
    key: ref,
    scope: SCOPE,
    branchId: 'b1',
    branchName: 'Test Shop A',
    detail: name,
    body: { description: name, category_id: 'c1', unit_id: 'u1', sell_minor: 1500, cost_minor: 1000, client_ref: ref },
    newItem: shown(ref, name),
    now: new Date(T0 + minutes * 60_000),
    onlineAsOf: new Date(T0 - 3_600_000).toISOString(),
  });
}

/** A cash sale kept offline, made `minutes` after T0, of `productId`. */
function sale(id: string, minutes: number, productId: string, patch: Partial<OutboxItem> = {}): OutboxItem {
  return {
    id,
    scope: SCOPE,
    key: `key-${id}`,
    request: { payment_method: 'cash', lines: [{ product_id: productId, qty: '1', unit_price_minor: 1500 }], client_sale_id: id, recorded_offline: true },
    occurredAt: new Date(T0 + minutes * 60_000).toISOString(),
    branchId: 'b1',
    branchName: 'Test Shop A',
    method: 'cash',
    totalMinor: 1500,
    lines: [],
    provisionalNo: provisionalNumber(id),
    state: 'queued',
    attempts: 0,
    nextAttemptAt: T0,
    ...patch,
  };
}

/** A delivery kept offline, made `minutes` after T0, of `productId`. */
function delivery(key: string, minutes: number, productId: string): OutboxItem {
  return offlineEntry({
    kind: 'purchase',
    key,
    scope: SCOPE,
    branchId: 'b1',
    branchName: 'Test Shop A',
    body: { payment_method: 'cash', purchased_on: '2026-12-07', lines: [{ product_id: productId, cost_minor: 1000, qty_by_branch: [{ branch_id: 'b1', qty: '5' }] }] },
    now: new Date(T0 + minutes * 60_000),
    onlineAsOf: new Date(T0 - 3_600_000).toISOString(),
  });
}

describe('a new item kept on the phone (#1055)', () => {
  it('goes to the item route exactly as the form sends it, with its temporary id and no offline block', () => {
    const it0 = newItem(1);
    expect(it0.entry?.path).toBe('/api/v1/retail/products');
    expect(it0.entry?.body).toEqual({ description: 'Test Offline Soap', category_id: 'c1', unit_id: 'u1', sell_minor: 1500, cost_minor: 1000, client_ref: REF });
    expect(it0.entry?.words).toBe('New item, Test Offline Soap');
    expect(newItemRef(it0)).toBe(REF);
    // Any other entry or a sale has no temporary id of its own.
    expect(newItemRef(delivery('k-d', 2, REF))).toBeUndefined();
    expect(newItemRef(sale('s1', 3, REF))).toBeUndefined();
  });

  it('makes a sale and a delivery that name its temporary id wait for it, and nothing else', () => {
    const items = [newItem(1), delivery('k-d', 2, REF), sale('s1', 3, REF), sale('s2', 4, 'p-old')];
    expect(waitsOn(items[1] as OutboxItem, items).map((i) => i.id)).toEqual([REF]);
    expect(waitsOn(items[2] as OutboxItem, items).map((i) => i.id)).toEqual([REF]);
    expect(waitsOn(items[3] as OutboxItem, items)).toEqual([]);
    // The item goes first: it is the oldest and waits on nothing.
    expect(nextToSend(items, T0 + 3_600_000)?.id).toBe(REF);
    expect(waitsOnWords(items[2] as OutboxItem, items)).toBe('Waits for the new item Test Offline Soap to be sent first.');
  });

  it('never lets a refused new item hold up what does not use it, and says which item the others wait for', () => {
    const refused = { ...newItem(1), state: 'failed' as const, error: { code: 'validation_failed', message: 'This name is in your list already.' } };
    const items = [refused, sale('s1', 2, REF), sale('s2', 3, 'p-old')];
    expect(sendable(items).map((i) => i.id)).toEqual(['s2']);
    expect(nextToSend(items, T0 + 3_600_000)?.id).toBe('s2');
    expect(waitsOnWords(items[1] as OutboxItem, items)).toBe('Waits for the new item Test Offline Soap, which was not recorded. Fix that item first; this is sent after it.');
    // Still waiting to sync, and counted.
    expect(waiting(items).map((i) => i.id)).toEqual([REF, 's1', 's2']);
  });

  it('lets what uses it go once the item is sent, still naming the temporary id for the server to resolve', () => {
    const sent = { ...newItem(1), state: 'sent' as const, recorded: { id: 'p-real', waiting: false } };
    const items = [sent, sale('s1', 2, REF)];
    expect(nextToSend(items, T0 + 3_600_000)?.id).toBe('s1');
    expect(JSON.stringify(nextToSend(items, T0 + 3_600_000)?.request)).toContain(REF);
  });

  it('shows the new item at once in every saved list, until a refresh brings the real one', () => {
    const catalogue: Catalogue = { pricesAsOf: new Date(T0).toISOString(), products: { b1: [shown('p-old', 'Test Old Rope')], b2: [] }, customers: [] };
    const merged = withNewItems(catalogue, [newItem(1)]);
    expect(merged?.products.b1?.map((p) => p.id)).toEqual([REF, 'p-old']);
    expect(merged?.products.b2?.map((p) => p.id)).toEqual([REF]);
    // Sent, it stays under its temporary id until the copy holds the real item.
    const sent = { ...newItem(1), state: 'sent' as const, recorded: { id: 'p-real', waiting: false } };
    expect(newItemsOf([sent], []).map((p) => p.id)).toEqual([REF]);
    expect(newItemsOf([sent], [shown('p-real')])).toEqual([]);
    // Online, only the items the server already has (review of #1056): an online save never names one it does not know.
    expect(newItemsOf([newItem(1)], [], true)).toEqual([]);
    expect(newItemsOf([sent], [], true).map((p) => p.id)).toEqual([REF]);
    expect(withNewItems(catalogue, [newItem(1)], true)).toBe(catalogue);
    // Nothing saved on the phone yet: nothing to add to.
    expect(withNewItems(null, [newItem(1)])).toBeNull();
    expect(withNewItems(catalogue, [])).toBe(catalogue);
  });
});

function setup(send: (item: OutboxItem) => Promise<Answer>) {
  let now = T0 + 3_600_000;
  const store = memoryStore();
  const sent: string[] = [];
  const deps: SyncDeps = {
    store,
    scope: SCOPE,
    send: async (i) => {
      sent.push(i.id);
      return send(i);
    },
    refreshSession: vi.fn(async () => false),
    report: vi.fn(async (i: OutboxItem): Promise<Decision> => ({ id: `f-${i.id}`, client_sale_id: i.id, status: 'open' })),
    decisions: vi.fn(async (): Promise<Decision[]> => []),
    now: () => now,
    later: () => () => {},
  };
  return { engine: new SyncEngine(deps), sent, tick: (ms: number) => (now += ms) };
}

describe('sending a new item and what uses it (#1055)', () => {
  it('sends the item, then the delivery and the sale in the order they were made, each once', async () => {
    const { engine, sent } = setup(async (i) => ({ status: 201, body: { id: i.entry ? `real-${i.id}` : `sale-${i.id}`, sale_no: 'RS-1' } }));
    await engine.queue(sale('s1', 3, REF));
    await engine.queue(delivery('k-d', 2, REF));
    await engine.queue(newItem(1));
    await engine.sync();
    await engine.sync();
    expect(sent).toEqual([REF, 'k-d', 's1']);
    expect(inOrder(engine.snapshot().items).map((i) => i.state)).toEqual(['sent', 'sent', 'sent']);
  });

  it('keeps a sale of a refused item waiting while the rest goes, and sends both once the item is fixed', async () => {
    let refuse = true;
    const { engine, sent } = setup(async (i) => {
      if (i.entry?.kind === 'item' && refuse) return { status: 422, body: { code: 'validation_failed', detail: 'Check the fields.', errors: [{ field: 'description', message: 'This name is in your list already.' }] } };
      return { status: 201, body: { id: `id-${i.id}`, sale_no: 'RS-1' } };
    });
    await engine.queue(newItem(1));
    await engine.queue(sale('s1', 2, REF));
    await engine.queue(sale('s2', 3, 'p-old'));
    await engine.sync();
    expect(sent).toEqual([REF, 's2']);
    const items = engine.snapshot().items;
    expect(items.find((i) => i.id === REF)?.state).toBe('failed');
    expect(items.find((i) => i.id === REF)?.error?.message).toBe('This name is in your list already.');
    expect(items.find((i) => i.id === 's1')?.state).toBe('queued');
    expect(waitsOnWords(items.find((i) => i.id === 's1') as OutboxItem, items)).toContain('which was not recorded');

    // Fixed on the phone: a new name under the same temporary id, sent again, then the sale that uses it.
    refuse = false;
    await engine.amendNewItem(REF, { body: { description: 'Test Offline Soap Bar', sell_minor: 1500 }, words: 'New item, Test Offline Soap Bar', newItem: shown(REF, 'Test Offline Soap Bar') });
    await engine.sync();
    expect(sent).toEqual([REF, 's2', REF, 's1']);
    const fixed = engine.snapshot().items.find((i) => i.id === REF);
    expect(fixed?.entry?.body).toEqual({ description: 'Test Offline Soap Bar', sell_minor: 1500, client_ref: REF });
    expect(engine.snapshot().items.every((i) => i.state === 'sent')).toBe(true);
  });

  it('put right after a try without an answer: what it says now was never sent before, so one refusal of it is certain', async () => {
    let answer = async (): Promise<Answer> => { throw new TypeError('Failed to fetch'); };
    const { engine } = setup(() => answer());
    await engine.queue(newItem(1));
    await engine.sync();
    answer = async () => ({ status: 422, body: { code: 'validation_failed', detail: 'Check the fields.' } });
    await engine.syncNow();
    const now = () => engine.snapshot().items[0] as OutboxItem;
    expect(mayBeRecorded(now())).toBe(true);
    await engine.sendAgain(REF);
    expect(mayBeRecorded(now())).toBe(false);
    await engine.amendNewItem(REF, { body: { description: 'Test Offline Soap Bar', sell_minor: 1500 }, words: 'New item, Test Offline Soap Bar', newItem: shown(REF, 'Test Offline Soap Bar') });
    expect([now().state, mayBeRecorded(now())]).toEqual(['failed', false]);
  });

  it('sends the item again under the same temporary id after a lost answer, so it is made once', async () => {
    let first = true;
    const { engine, sent, tick } = setup(async (i) => {
      if (first) {
        first = false;
        throw new TypeError('Failed to fetch');
      }
      return { status: i.entry ? 200 : 201, body: { id: `id-${i.id}`, sale_no: 'RS-1' } };
    });
    await engine.queue(newItem(1));
    await engine.queue(sale('s1', 2, REF));
    await engine.sync();
    expect(sent).toEqual([REF]);
    tick(10_000);
    await engine.sync();
    expect(sent).toEqual([REF, REF, 's1']);
    const again = engine.snapshot().items.find((i) => i.id === REF);
    expect(again?.entry?.body.client_ref).toBe(REF);
    expect(again?.key).toBe(REF);
  });
});

describe('the price a Fix opens with (#1055, review of #1056)', () => {
  it('writes integer minor units as typed, with no floating point', () => {
    expect(minorText(150000, 'UGX')).toBe('150000');
    expect(minorText(1250, 'KES')).toBe('12.50');
    expect(minorText(5, 'KES')).toBe('0.05');
  });
});

describe('the item as the server made it (#1055, review of #1056)', () => {
  it('shows the server\'s code, name and price once the new item is sent, under its temporary id until a refresh', () => {
    const answer = classifyEntry(200, { id: 'real-1', code: 'SOP-0002', description: 'Test Offline Soap', sell_minor: 1500 });
    const sent = applyOutcome({ ...newItem(1), entry: { ...newItem(1).entry!, newItem: shown(REF, 'Test Offline Soap Bar') } }, answer, T0);
    expect(sent.state).toBe('sent');
    expect(sent.entry?.newItem).toMatchObject({ id: REF, code: 'SOP-0002', description: 'Test Offline Soap', sell_minor: 1500 });
  });

  it('knows the id of every kind of record from the server\'s own answer, a Quick add too', () => {
    // The types are those of the API's contract, so an answer the server does not send does not compile.
    type S = components['schemas'];
    const answers = {
      item: { id: 'r-1', code: 'SOP-0002', description: 'Test Offline Soap' } satisfies S['RetailProduct'],
      'quick-add': { product_id: 'r-1', code: 'SOP-0002', description: 'Test Offline Soap', item_made: true, category_made: false, unit_made: false } satisfies S['RetailQuickAdd'],
      category: { id: 'r-1', name: 'Test Pails' } satisfies S['RetailCategory'],
      unit: { id: 'r-1', name: 'pail' } satisfies S['RetailUnit'],
      party: { id: 'r-1', name: 'Test Porter' } satisfies S['RetailCashParty'],
      supplier: { id: 'r-1', name: 'Test Depot' } satisfies S['RetailSupplier'],
      customer: { id: 'r-1', name: 'Test Buyer' } satisfies S['RetailCustomer'],
      advance: { id: 'r-1', party_id: 'p-1', branch_id: 'b1' } satisfies S['RetailAdvance'],
    };
    expect(Object.keys(answers).sort()).toEqual([...RECORD_KINDS].sort());
    for (const kind of RECORD_KINDS) expect(classifyEntry(201, answers[kind as keyof typeof answers], kind), kind).toMatchObject({ kind: 'sent', recorded: { id: 'r-1', waiting: false } });
  });

  it('shows a Quick add once when it was sent without the server\'s id kept: it is the item with its code', () => {
    const sent = { ...newItem(1), state: 'sent' as const, recorded: { id: '', waiting: false }, entry: { ...newItem(1).entry!, kind: 'quick-add' as const, newItem: { ...shown(), code: 'SOP-0002' } } };
    expect(newItemsOf([sent], [{ ...shown('p-other'), code: 'SOP-0001' }]).map((p) => p.id)).toEqual([REF]);
    expect(newItemsOf([sent], [{ ...shown('p-real'), code: 'sop-0002' }])).toEqual([]);
  });

  it('keeps the answer of an entry that is not a new item as before', () => {
    // No `made`, which is for a new item only. The amount the server recorded is kept since issue #1740 (ADR-249), so the
    // phone can say it when it is not the one it shows.
    expect(classifyEntry(201, { id: 'e1', amount_minor: 1000 })).toEqual({ kind: 'sent', recorded: { id: 'e1', waiting: false, server: { amountMinor: 1000 } } });
  });
});

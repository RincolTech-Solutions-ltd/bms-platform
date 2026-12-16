import { describe, expect, it, vi } from 'vitest';
import { keptAdvancesOf } from '../areas/staff/retail/advances';
import { PHONE_REVIEW, carriedWindows, keptCountBody, phoneReview, recountNamed } from '../areas/staff/retail/count-save-state';
import { needsInternetWords } from './keep-entry';
import { doing } from '../areas/staff/retail/purchasing-ui';
import { offlineEntry } from './entries';
import { RENAMED_KINDS, classifyEntry, newItemRef, waitsOn, waitsOnWords, type EntryKind, type OutboxItem } from './outbox';
import { memoryStore } from './store';
import { SyncEngine, type Answer, type Decision, type SyncDeps } from './sync-engine';
import type { StockRow } from '../api/retail';

// The last slice of issue #1055 (ADR-154; FR-RET-114, NFR-OFF-16): the whole stock count kept on the phone, a repayment of an
// advance itself still kept on the phone, Move stock and usage of an item added offline, and what stays online said before the
// person starts. Same outbox, same rules: order kept, a key per entry, what waits says what it waits on, a refused parent
// holds only its own children. Fabricated names and amounts.

const SCOPE = 'test.example|u1';
const T0 = Date.parse('2026-12-08T08:00:00Z');
const ADVANCE = '00000000-0000-4000-8000-000000000601';
const ITEM = '00000000-0000-4000-8000-000000000602';
const CUSTOMER = '00000000-0000-4000-8000-000000000603';

function entry(kind: EntryKind, key: string, minutes: number, body: Record<string, unknown>, extra: Partial<Parameters<typeof offlineEntry>[0]> = {}): OutboxItem {
  return offlineEntry({ kind, key, scope: SCOPE, branchId: 'b1', branchName: 'Test Shop A', body, now: new Date(T0 + minutes * 60_000), onlineAsOf: new Date(T0 - 3_600_000).toISOString(), ...extra });
}

const advance = (minutes: number, ref = ADVANCE, key = ref) =>
  entry('advance', key, minutes, { branch_id: 'b1', party_id: 'party-1', principal_minor: 30_000, client_ref: ref }, { amountMinor: 30_000, detail: 'Test Owner', newRecord: { id: ref, name: 'to Test Owner' } });
const repayment = (key: string, minutes: number, advanceId = ADVANCE) =>
  entry('repayment', key, minutes, { branch_id: 'b1', amount_minor: 10_000, method: 'cash' }, { path: `/api/v1/retail/advances/${advanceId}/repayments`, amountMinor: 10_000 });
const newItem = (minutes: number) =>
  entry('item', ITEM, minutes, { description: 'Test Mop', client_ref: ITEM }, { newItem: { id: ITEM, description: 'Test Mop', code: 'New item', qty: '0' } });
const count = (key: string, minutes: number, productId: string) =>
  entry('stocktake', key, minutes, keptCountBody('b1', [{ product_id: productId, counted_qty: '6' }], []), { detail: '1 item' });

function setup(send: (item: OutboxItem) => Promise<Answer>) {
  const sent: string[] = [];
  const deps: SyncDeps = {
    store: memoryStore(),
    scope: SCOPE,
    send: async (i) => {
      sent.push(i.id);
      return send(i);
    },
    refreshSession: vi.fn(async () => false),
    report: vi.fn(async (i: OutboxItem): Promise<Decision> => ({ id: `f-${i.id}`, client_sale_id: i.id, status: 'open' })),
    decisions: vi.fn(async (): Promise<Decision[]> => []),
    now: () => T0 + 3_600_000,
    later: () => () => {},
  };
  return { engine: new SyncEngine(deps), sent };
}

describe('the whole stock count on the phone (#1055, ADR-154)', () => {
  it('goes to the count route committed at once, with its key and the day it was made', () => {
    const item = count('k-c', 5, 'p1');
    expect(item.entry?.path).toBe('/api/v1/retail/stocktakes');
    expect(item.entry?.words).toBe('Stock count, 1 item');
    expect(item.entry?.body).toMatchObject({ branch_id: 'b1', commit: true, acknowledged: [], lines: [{ product_id: 'p1', counted_qty: '6' }] });
    expect(item.entry?.body.offline).toEqual({ occurred_at: new Date(T0 + 5 * 60_000).toISOString(), online_as_of: new Date(T0 - 3_600_000).toISOString(), rules: 2 });
    expect(item.key).toBe('k-c');
  });

  it('works out the difference on the phone against its copy of the sheet', () => {
    const sheet = new Map<string, StockRow>([['p1', { product_id: 'p1', code: 'SOAP', description: 'Test Soap', qty: '10' }]]);
    const review = phoneReview([{ product_id: 'p1', counted_qty: '8' }, { product_id: 'p2', counted_qty: '3' }], sheet, 'b1');
    expect(review.id).toBe(PHONE_REVIEW);
    expect(review.status).toBe('draft');
    expect(review.lines?.[0]).toMatchObject({ description: 'Test Soap', expected_qty: '10', counted_qty: '8', variance_qty: '-2.000' });
    // An item the copy does not hold (a new item added on the phone) holds nothing yet.
    expect(review.lines?.[1]).toMatchObject({ expected_qty: '0', variance_qty: '3.000' });
  });

  it('a count refused because stock changed since is shown in the server words, as a refusal with Fix', () => {
    const detail = 'After this count was made on the phone, someone else recorded stock of Test Rice (2 out) at this branch.';
    const read = classifyEntry(409, { code: 'stock_changed_since_count', detail }, 'stocktake');
    expect(read).toEqual({ kind: 'refused', code: 'stock_changed_since_count', message: detail });
  });

  it('a count of a new item added on the phone waits for it and goes after it, once', async () => {
    const { engine, sent } = setup(async (i) => ({ status: 201, body: { id: `real-${i.id}` } }));
    const c = count('k-c', 2, ITEM);
    await engine.queue(c);
    await engine.queue(newItem(1));
    expect(waitsOnWords(c, engine.snapshot().items)).toBe('Waits for the new item Test Mop to be sent first.');
    await engine.sync();
    await engine.sync();
    expect(sent).toEqual([ITEM, 'k-c']);
  });
});

describe('a count still on the phone holds back later stock entries of its items (review of #1059)', () => {
  it('a later sale or move of a counted item waits for the count, saying so; one of another item does not', () => {
    const c = count('k-c', 1, 'p1');
    const sale: OutboxItem = { ...entry('expense', 'k-s', 2, {}), entry: undefined, request: { branch_id: 'b1', payment_method: 'cash', lines: [{ product_id: 'p1', qty: '3' }] } as never };
    const move = entry('transfer', 'k-t', 3, { to_branch_id: 'b2', lines: [{ product_id: 'p1', qty: '1' }] });
    const other = entry('usage', 'k-u', 4, { kind: 'used', lines: [{ product_id: 'p9', qty: '1' }] });
    const earlier = entry('usage', 'k-early', 0, { kind: 'used', lines: [{ product_id: 'p1', qty: '1' }] });
    const all = [earlier, c, sale, move, other];
    expect(waitsOnWords(sale, all)).toBe('Waits for the stock count to be sent first.');
    expect(waitsOn(move, all)).toEqual([c]);
    expect(waitsOn(other, all)).toEqual([]);
    // Made before the count, it goes first, as the count's own clash rule expects.
    expect(waitsOn(earlier, all)).toEqual([]);
    // Review of #1059, round 3: a refused count holds back a later move, never a sale.
    expect(waitsOnWords(move, [{ ...c, state: 'failed' }, move])).toBe('Waits for the stock count, which was not recorded. Fix that count first; this is sent after it.');
    expect(waitsOn(sale, [{ ...c, state: 'failed' }, sale])).toEqual([]);
    // An expense names no item and never waits on a count.
    expect(waitsOn(entry('expense', 'k-e', 5, { lines: [{ product_id: 'p1' }] }), all)).toEqual([]);
  });

  it('a count waiting on a refused new item keeps a later sale of a counted item behind it', async () => {
    let refuse = true;
    const { engine, sent } = setup(async (i) => {
      if (i.entry?.kind === 'item' && refuse) return { status: 422, body: { code: 'duplicate_product_name', detail: 'An item with this name exists.' } };
      return { status: 201, body: { id: `real-${i.id}` } };
    });
    await engine.queue(newItem(1));
    await engine.queue(entry('stocktake', 'k-c', 2, keptCountBody('b1', [{ product_id: ITEM, counted_qty: '6' }, { product_id: 'p1', counted_qty: '10' }], [])));
    await engine.queue(entry('usage', 'k-u', 3, { kind: 'used', lines: [{ product_id: 'p1', qty: '3' }] }));
    await engine.sync();
    expect(sent).toEqual([ITEM]);
    refuse = false;
    await engine.sendAgain(ITEM);
    await engine.sync();
    await engine.sync();
    expect(sent).toEqual([ITEM, ITEM, 'k-c', 'k-u']);
  });
});

describe('Fix of a refused count (review of #1059, round 3)', () => {
  it('brings the items the refusal names back empty, to be counted again, and the others as counted', () => {
    const back = recountNamed({
      branchId: 'b1', counts: { p1: '10', p2: '4' }, packCounts: {}, listed: ['p1', 'p2'], done: ['p1', 'p2'],
      names: { p1: 'Test Soap', p2: 'Test Rice' }, why: 'someone else recorded stock of Test Soap (2 out) at this branch',
    });
    expect(back.counts).toEqual({ p2: '4' });
    expect(back.listed).toEqual(['p1', 'p2']);
    expect(back.done).toEqual(['p2']);
  });

  it('brings back empty an item named by code, an item this phone moved after the count, and never a longer name (round 4)', () => {
    const base = { branchId: 'b1', counts: { p1: '10', p2: '4', p3: '6', p4: '2' }, packCounts: {}, listed: ['p1', 'p2', 'p3', 'p4'], done: ['p1', 'p2', 'p3', 'p4'] };
    const back = recountNamed(
      { ...base, names: { p1: 'Test Soap', p2: 'TST-RICE', p3: 'Test Soap Large', p4: 'Test Salt' }, why: 'someone else recorded stock of Test Soap (2 out), TST-RICE (1 out) at this branch' },
      new Set(['p4']),
    );
    expect(back.counts).toEqual({ p3: '6' });
  });
});

describe('lines carried over by Fix keep the times they were counted in (review of #1059, round 5)', () => {
  it('a longer name never clears a shorter one', () => {
    const back = recountNamed({ branchId: 'b1', counts: { p1: '10', p2: '3' }, packCounts: {}, listed: [], done: [], names: { p1: 'Test Soap', p2: 'Big Test Soap' }, why: 'someone else recorded stock of Big Test Soap (2 out) at this branch' });
    expect(back.counts).toEqual({ p1: '10' });
  });

  it("gives each carried line the refused count's times, or the times it was first counted in", () => {
    const first = { occurred_at: '2026-12-08T06:00:00.000Z', online_as_of: '2026-12-08T05:00:00.000Z' };
    const windows = carriedWindows({ branchId: 'b1', counts: { p1: '10', p2: '3' }, packCounts: {}, listed: [], done: [], madeAt: Date.parse('2026-12-08T08:00:00Z'), onlineAsOf: '2026-12-08T07:30:00.000Z', since: { p2: first } });
    expect(windows).toEqual({ p1: { occurred_at: '2026-12-08T08:00:00.000Z', online_as_of: '2026-12-08T07:30:00.000Z' }, p2: first });
    // A count of before round 5 carries no times: nothing is carried, and its lines are judged as counted now.
    expect(carriedWindows({ branchId: 'b1', counts: { p1: '10' }, packCounts: {}, listed: [], done: [] })).toEqual({});
  });
});

describe('a kept count is judged from when the phone was last online at its review (review of #1059, round 3)', () => {
  it('keeps the review time online_as_of, never a later ping before Save', () => {
    const item = offlineEntry({ kind: 'stocktake', key: 'k-c', scope: SCOPE, branchId: 'b1', branchName: 'Test Shop A', body: keptCountBody('b1', [], []), now: new Date(T0), onlineAsOf: '2026-12-08T07:00:00.000Z' });
    expect(item.entry?.body.offline).toEqual({ occurred_at: new Date(T0).toISOString(), online_as_of: '2026-12-08T07:00:00.000Z', rules: 2 });
  });
});

describe('a repayment of an advance kept on the phone (#1055, ADR-154)', () => {
  it('names the advance by its temporary id in its route and waits for it, saying which', () => {
    const a = advance(1);
    const r = repayment('k-r', 2);
    expect(newItemRef(a)).toBe(ADVANCE);
    expect(waitsOn(r, [a, r])).toEqual([a]);
    expect(waitsOnWords(r, [a, r])).toBe('Waits for the new advance to Test Owner to be sent first.');
    expect(waitsOnWords(r, [{ ...a, state: 'failed' }, r])).toBe('Waits for the new advance to Test Owner, which was not recorded. Fix that advance first; this is sent after it.');
    // A repayment of an advance the server has waits on nothing.
    expect(waitsOn(repayment('k-r2', 3, 'real-advance'), [a])).toEqual([]);
  });

  it('a refused advance is fixed in its own form, not renamed in place, and never waits on itself', () => {
    expect(RENAMED_KINDS).not.toContain('advance');
    const old = { ...advance(1), state: 'failed' as const };
    const fixed = advance(5, ADVANCE, 'k-new');
    expect(waitsOn(fixed, [old, fixed])).toEqual([]);
  });

  it('sends the advance first and the repayment after it, each once, while an unrelated entry is not held up', async () => {
    let refuse = true;
    const { engine, sent } = setup(async (i) => {
      if (i.entry?.kind === 'advance' && refuse) return { status: 422, body: { code: 'unknown_party', detail: 'No such active party.' } };
      return { status: 201, body: { id: `real-${i.id}` } };
    });
    await engine.queue(advance(1));
    await engine.queue(repayment('k-r', 2));
    await engine.queue(entry('expense', 'k-e', 3, { category_id: 'c1', item_id: 'i1', amount_minor: 5_000 }));
    await engine.sync();
    expect(sent).toEqual([ADVANCE, 'k-e']);
    expect(engine.snapshot().items.find((i) => i.id === 'k-r')?.state).toBe('queued');
    refuse = false;
    await engine.sendAgain(ADVANCE);
    await engine.sync();
    expect(sent).toEqual([ADVANCE, 'k-e', ADVANCE, 'k-r']);
  });

  it('lists a kept advance for a repayment until the server list holds what it became', () => {
    const a = advance(1);
    expect(keptAdvancesOf([a], [])).toEqual([{ id: ADVANCE, advance_no: 'New advance on this phone', party_name: 'Test Owner', principal_minor: 30_000, balance_minor: 30_000 }]);
    const sent = { ...a, state: 'sent' as const, recorded: { id: 'real-1', waiting: false } };
    expect(keptAdvancesOf([sent], [])).toHaveLength(1);
    expect(keptAdvancesOf([sent], [{ id: 'real-1' }])).toEqual([]);
    expect(keptAdvancesOf([{ ...a, state: 'discarded' as const }], [])).toEqual([]);
    // Review of #1059: one sent whose answer named no id is never listed twice.
    expect(keptAdvancesOf([{ ...a, state: 'sent' as const, recorded: { id: '', waiting: false } }], [])).toEqual([]);
  });
});

describe('a sale to a customer kept on the phone (review of #1058)', () => {
  it('waits for the customer, reading the sale request', () => {
    const customer = entry('customer', CUSTOMER, 1, { name: 'Test Buyer', client_ref: CUSTOMER }, { newRecord: { id: CUSTOMER, name: 'Test Buyer' } });
    const sale: OutboxItem = { ...entry('expense', 'k-s', 2, {}), entry: undefined, request: { branch_id: 'b1', customer_id: CUSTOMER, payment_method: 'cash', lines: [] } as never };
    expect(waitsOnWords(sale, [customer, sale])).toBe('Waits for the new customer Test Buyer to be sent first.');
  });
});

describe('what stays online (#1055, ADR-154)', () => {
  it('is said plainly before the person starts', () => {
    expect(needsInternetWords('Deleting a sale')).toBe('Deleting a sale needs the internet. It is not kept on this phone. Connect, then do it here.');
    // Review of #1059: a purchasing button's label as the doing of it.
    expect(['Void this delivery', 'Cancel this order', 'Release the hold', 'Reverse this payment', 'Open'].map(doing)).toEqual(['Voiding this delivery', 'Cancelling this order', 'Releasing the hold', 'Reversing this payment', 'Opening']);
    expect(doing('Stop this order')).toBe('"Stop this order"');
  });
});

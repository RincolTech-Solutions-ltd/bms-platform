import { describe, expect, it, vi } from 'vitest';
import { newItemsOf } from './catalogue';
import { offlineEntry } from './entries';
import { keptRecordsOf } from './offline-context';
import { newItemRef, recordNoun, waitsOn, waitsOnWords, type EntryKind, type OutboxItem } from './outbox';
import { memoryStore } from './store';
import { SyncEngine, type Answer, type Decision, type SyncDeps } from './sync-engine';

// A category, unit, beneficiary, supplier or customer added on the phone with no network, and Quick add (issue #1055, ADR-153;
// FR-RET-113, NFR-OFF-15): each has a temporary id, shows at once in the pickers of the screens whose routes resolve it, and
// goes before what names it, which carries that id; one that waits on it never holds up the rest, says what it waits for,
// and goes once that record is sent. Fabricated names and amounts.

const SCOPE = 'test.example|u1';
const T0 = Date.parse('2026-12-08T08:00:00Z');
const SUPPLIER = '00000000-0000-4000-8000-000000000501';
const PARTY = '00000000-0000-4000-8000-000000000502';
const CATEGORY = '00000000-0000-4000-8000-000000000503';

/** A record added in the shared add sheet, as useRecordAdd keeps it, made `minutes` after T0. */
function record(kind: EntryKind, ref: string, name: string, minutes: number, extra: Record<string, unknown> = {}): OutboxItem {
  return offlineEntry({
    kind,
    key: ref,
    scope: SCOPE,
    branchId: 'b1',
    branchName: 'Test Shop A',
    detail: name,
    body: { name, ...extra, client_ref: ref },
    newRecord: { id: ref, name, ...(extra.kind ? { kind: String(extra.kind) } : {}), active: true },
    now: new Date(T0 + minutes * 60_000),
    onlineAsOf: new Date(T0 - 3_600_000).toISOString(),
  });
}

/** An entry kept offline, made `minutes` after T0. */
function entry(kind: EntryKind, key: string, minutes: number, body: Record<string, unknown>): OutboxItem {
  return offlineEntry({ kind, key, scope: SCOPE, branchId: 'b1', branchName: 'Test Shop A', body, now: new Date(T0 + minutes * 60_000), onlineAsOf: new Date(T0 - 3_600_000).toISOString() });
}

const delivery = (key: string, minutes: number, supplierId: string) =>
  entry('purchase', key, minutes, { supplier_id: supplierId, payment_method: 'cash', purchased_on: '2026-12-08', lines: [{ product_id: 'p1', cost_minor: 1000, qty_by_branch: [{ branch_id: 'b1', qty: '2' }] }] });
const expense = (key: string, minutes: number, partyId: string) =>
  entry('expense', key, minutes, { category_id: 'ec1', item_id: 'ei1', party_id: partyId, amount_minor: 5000 });

function setup(send: (item: OutboxItem) => Promise<Answer>) {
  let now = T0 + 3_600_000;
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
    now: () => now,
    later: () => () => {},
  };
  return { engine: new SyncEngine(deps), sent, tick: (ms: number) => (now += ms) };
}

describe('a record added on the phone (#1055, ADR-153)', () => {
  it('goes to its own route exactly as the add sheet sends it, with its temporary id and no offline block', () => {
    const cases: [EntryKind, string, string][] = [
      ['category', '/api/v1/retail/categories', 'New category, Test Ropes'],
      ['unit', '/api/v1/retail/units', 'New unit, Test Ropes'],
      ['party', '/api/v1/retail/cash-parties', 'New name, Test Ropes'],
      ['supplier', '/api/v1/retail/suppliers', 'New supplier, Test Ropes'],
      ['customer', '/api/v1/retail/customers', 'New customer, Test Ropes'],
    ];
    for (const [kind, path, words] of cases) {
      const item = record(kind, SUPPLIER, 'Test Ropes', 1);
      expect(item.entry?.path).toBe(path);
      expect(item.entry?.words).toBe(words);
      expect(item.entry?.body).toEqual({ name: 'Test Ropes', client_ref: SUPPLIER });
      expect(item.key).toBe(SUPPLIER);
      expect(newItemRef(item)).toBe(SUPPLIER);
    }
    // A party is named in the screen's words.
    const named = offlineEntry({ kind: 'party', key: PARTY, scope: SCOPE, branchId: 'b1', branchName: 'A', detail: 'Test Porter', title: 'New beneficiary', body: { name: 'Test Porter', kind: 'other', client_ref: PARTY }, now: new Date(T0) });
    expect(named.entry?.words).toBe('New beneficiary, Test Porter');
  });

  it('Quick add goes under its key dated the day it was made, and its new item shows in the lists on the phone', () => {
    const quick = offlineEntry({
      kind: 'quick-add', key: 'qa-key', scope: SCOPE, branchId: 'b1', branchName: 'A', detail: 'Test Nylon Rope',
      body: { description: 'Test Nylon Rope', sell_minor: 2000, qty: '3', branch_id: 'b1', client_ref: 'qa-key' },
      newItem: { id: 'qa-key', code: 'New item', description: 'Test Nylon Rope', sell_minor: 2000, active: true, qty: '0', version: 1 },
      now: new Date(T0),
    });
    expect(quick.entry?.path).toBe('/api/v1/retail/quick-add');
    // Issue #1161 (ADR-174): this build says its rules version, so the server asks the buying price of its Quick add.
    expect(quick.entry?.body.offline).toEqual({ occurred_at: new Date(T0).toISOString(), rules: 2 });
    expect(newItemRef(quick)).toBe('qa-key');
    expect(newItemsOf([quick]).map((p) => p.description)).toEqual(['Test Nylon Rope']);
  });

  it('a delivery naming a new supplier waits for it and says so; a failed one says to fix it first', () => {
    const supplier = record('supplier', SUPPLIER, 'Test Depot', 1);
    const bought = delivery('k-d', 2, SUPPLIER);
    const other = delivery('k-o', 3, 's-real');
    const items = [supplier, bought, other];
    expect(waitsOn(bought, items).map((i) => i.id)).toEqual([SUPPLIER]);
    expect(waitsOn(other, items)).toEqual([]);
    expect(waitsOnWords(bought, items)).toBe('Waits for the new supplier Test Depot to be sent first.');
    expect(waitsOnWords(bought, [{ ...supplier, state: 'failed' }, bought])).toBe('Waits for the new supplier Test Depot, which was not recorded. Fix that supplier first; this is sent after it.');
    expect(recordNoun(record('party', PARTY, 'Test Porter', 1))).toBe('name');
    expect(waitsOnWords(expense('k-e', 2, PARTY), [record('party', PARTY, 'Test Porter', 1)])).toBe('Waits for the new name Test Porter to be sent first.');
  });

  it('lists a kept record in its pickers until the server list holds it, and online only one the server has', () => {
    const waitingOne = record('category', CATEGORY, 'Test Ropes', 1);
    const sentOne = { ...record('category', 'c-temp-2', 'Test Pails', 2), state: 'sent' as const, recorded: { id: 'c-real-2', waiting: false } };
    const discardedOne = { ...record('category', 'c-temp-3', 'Test Gone', 3), state: 'discarded' as const };
    const items = [waitingOne, sentOne, discardedOne, record('unit', 'u-temp', 'Test Coil', 4)];
    expect(keptRecordsOf(items, 'category').map((r) => r.name)).toEqual(['Test Ropes', 'Test Pails']);
    // Online: only those the server has, so an online save never names one it does not know yet.
    expect(keptRecordsOf(items, 'category', [], true).map((r) => r.name)).toEqual(['Test Pails']);
    // Once a refresh brings the real record, the kept one is dropped.
    expect(keptRecordsOf(items, 'category', [{ id: 'c-real-2' }]).map((r) => r.name)).toEqual(['Test Ropes']);
    expect(keptRecordsOf(items, 'unit').map((r) => r.id)).toEqual(['u-temp']);
  });
});

describe('sending a new record and what names it (#1055, ADR-153)', () => {
  it('sends the supplier and the party first, then the delivery and the expense, in the order made, each once', async () => {
    const { engine, sent } = setup(async (i) => ({ status: 201, body: { id: `real-${i.id}` } }));
    await engine.queue(expense('k-e', 4, PARTY));
    await engine.queue(delivery('k-d', 3, SUPPLIER));
    await engine.queue(record('party', PARTY, 'Test Porter', 2, { kind: 'other' }));
    await engine.queue(record('supplier', SUPPLIER, 'Test Depot', 1));
    await engine.sync();
    await engine.sync();
    expect(sent).toEqual([SUPPLIER, PARTY, 'k-d', 'k-e']);
    expect(engine.snapshot().items.every((i) => i.state === 'sent')).toBe(true);
  });

  it('keeps a delivery of a refused supplier waiting while the rest goes, and sends both once the supplier is renamed', async () => {
    let refuse = true;
    const { engine, sent } = setup(async (i) => {
      if (i.entry?.kind === 'supplier' && refuse) return { status: 409, body: { code: 'duplicate_supplier', detail: 'A supplier with this name exists.' } };
      return { status: 201, body: { id: `real-${i.id}` } };
    });
    await engine.queue(record('supplier', SUPPLIER, 'Test Depot', 1));
    await engine.queue(delivery('k-d', 2, SUPPLIER));
    await engine.queue(expense('k-e', 3, 'party-real'));
    await engine.sync();
    expect(sent).toEqual([SUPPLIER, 'k-e']);
    const items = engine.snapshot().items;
    expect(items.find((i) => i.id === SUPPLIER)?.state).toBe('failed');
    expect(items.find((i) => i.id === SUPPLIER)?.error?.message).toBe('A supplier with this name exists.');
    expect(items.find((i) => i.id === 'k-d')?.state).toBe('queued');

    // Renamed on the phone under the same temporary id: sent again, then the delivery that names it.
    refuse = false;
    await engine.amendNewItem(SUPPLIER, { body: { name: 'Test Depot Two' }, words: 'New supplier, Test Depot Two', newRecord: { id: SUPPLIER, name: 'Test Depot Two', active: true } });
    await engine.sync();
    expect(sent).toEqual([SUPPLIER, 'k-e', SUPPLIER, 'k-d']);
    const fixed = engine.snapshot().items.find((i) => i.id === SUPPLIER);
    expect(fixed?.entry?.body).toEqual({ name: 'Test Depot Two', client_ref: SUPPLIER });
    expect(fixed?.entry?.newRecord?.name).toBe('Test Depot Two');
  });

  it('sends a record again under the same temporary id after a lost answer, so it is made once', async () => {
    let first = true;
    const { engine, sent, tick } = setup(async (i) => {
      if (first) {
        first = false;
        throw new TypeError('Failed to fetch');
      }
      return { status: i.entry?.kind === 'supplier' ? 200 : 201, body: { id: `real-${i.id}` } };
    });
    await engine.queue(record('supplier', SUPPLIER, 'Test Depot', 1));
    await engine.queue(delivery('k-d', 2, SUPPLIER));
    await engine.sync();
    expect(sent).toEqual([SUPPLIER]);
    tick(10_000);
    await engine.sync();
    expect(sent).toEqual([SUPPLIER, SUPPLIER, 'k-d']);
    expect(engine.snapshot().items.find((i) => i.id === SUPPLIER)?.entry?.body.client_ref).toBe(SUPPLIER);
  });
});

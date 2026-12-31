import { describe, expect, it, vi } from 'vitest';
import type { Me } from '../api/client';
import type { Product } from '../api/retail';
import { hasNoPrice } from '../areas/staff/retail/price-state';
import { newLine, type Draft } from '../areas/staff/retail/sale-state';
import { offlineProblem, offlineSale, readPriceLists, refreshCatalogue, type CatalogueSource } from './catalogue';
import { sentWords } from './entries';
import { classifyEntry, sendable, waitsOnWords, type OutboxItem } from './outbox';
import { defaultList, listRefOf, listsToOffer, realListId, refInUse, resolvedHere, withKeptPrices, withListChange as changed, withSavedPrices, type SavedPriceList } from './price-lists';
import { memoryStore, type Catalogue } from './store';

// The price lists on the phone (issue #1613, ADR-243): what the copy keeps, what a save puts in it, what an entry still on the phone adds,
// and the price a sale kept offline takes. Every name and amount is invented.

const today = '2026-12-28';
const cable = { id: 'p1', description: 'Test Cable', unit_id: 'metre', unit: 'metre', sell_minor: 1_000, packs: [{ unit_id: 'roll', unit: 'roll', factor: '100.000', active: true, purpose: 'both' }] } as Product;
const list = (over: Partial<SavedPriceList> = {}): SavedPriceList => ({ id: 'w', name: 'Wholesale', strict: false, prices: [], ...over });
const price = (minor: number, over: object = {}) => ({ product_id: 'p1', unit_id: 'metre', min_qty: '0.000', price_minor: minor, ...over });
const copy = (priceLists?: SavedPriceList[], over: Partial<Catalogue> = {}): Catalogue => ({ pricesAsOf: '2026-12-28T08:00:00Z', products: { b1: [cable] }, customers: [], ...(priceLists ? { priceLists } : {}), ...over });
let n = 0;
const entry = (kind: 'purchase' | 'quick-add', body: object, over: Partial<OutboxItem> = {}): OutboxItem => ({
  id: `e${++n}`, scope: 's', key: `k${n}`, occurredAt: `2026-12-28T09:00:${String(n).padStart(2, '0')}Z`, branchId: 'b1', branchName: 'Test Shop', totalMinor: 0, lines: [], provisionalNo: 'OFF', state: 'queued', attempts: 0, nextAttemptAt: 0,
  entry: { kind, path: '/x', body: body as Record<string, unknown>, words: 'Delivery' }, ...over,
});
const withListChange = (c: Catalogue, change: Parameters<typeof changed>[1]) => changed(c, change, today);
const now = (c: Catalogue | null, unit?: string, qty = 1_000, item: Product = cable) => c?.priceLists?.map((l) => [l.name, resolvedHere(l, item, unit, qty, 1_000, today).unit_price_minor]);

describe('a wholesale price in the copy', () => {
  it('is there as soon as the server says it is saved, and gone when it was taken off', () => {
    const saved = withSavedPrices(copy([list({ prices: [price(900), price(80_000, { unit_id: 'roll' })] })]), { price_list_id: 'w', price_list: 'Wholesale', prices: [{ product_id: 'p1', unit_id: 'metre', price_minor: 850 }, { product_id: 'p1', unit_id: 'roll' }] });
    expect(now(saved)).toEqual([['Wholesale', 850]]);
    expect(saved.priceLists?.[0]?.prices).toHaveLength(1);
  });

  it('comes with its list when that was made by the same save, and is not kept for someone who has no lists here', () => {
    const answer = { price_list_id: 'new', price_list: 'Wholesale', prices: [{ product_id: 'p1', unit_id: 'metre', price_minor: 850 }] };
    expect(now(withSavedPrices(copy([]), answer))).toEqual([['Wholesale', 850]]);
    expect(withSavedPrices(copy(), answer).priceLists).toBeUndefined();
  });

  it('is read from an entry still on the phone, a unit without an id being the own unit of the item', () => {
    const items = [entry('purchase', { wholesale_list_id: 'w', lines: [{ product_id: 'p1', wholesale_prices: [{ price_minor: 870 }, { unit_id: 'roll', price_minor: 82_000 }] }] })];
    const c = withKeptPrices(copy([list({ prices: [price(900)] })]), items);
    expect(now(c)).toEqual([['Wholesale', 870]]);
    expect(now(c, 'roll')).toEqual([['Wholesale', 82_000]]);
    expect(c?.priceLists?.[0]?.prices).toHaveLength(2);
  });

  it('is not taken from an entry the server refused or a manager discarded', () => {
    const body = { wholesale_list_id: 'w', lines: [{ product_id: 'p1', wholesale_prices: [{ price_minor: 870 }] }] };
    for (const state of ['failed', 'discarded', 'sent'] as const) expect(now(withKeptPrices(copy([list({ prices: [price(900)] })]), [entry('purchase', body, { state })]))).toEqual([['Wholesale', 900]]);
  });

  it('of the very first entry makes Wholesale on the phone, once for several entries', () => {
    const body = (minor: number) => ({ wholesale_list_ref: 'ref-1', lines: [{ product_id: 'p1', wholesale_prices: [{ price_minor: minor }] }] });
    const items = [entry('purchase', body(870)), entry('purchase', body(860))];
    const c = withKeptPrices(copy([]), items);
    expect(c?.priceLists?.map((l) => [l.id, l.name, l.made])).toEqual([['ref-1', 'Wholesale', true]]);
    expect(now(c)).toEqual([['Wholesale', 860]]);
    expect(refInUse(items)).toBe('ref-1');
    expect(refInUse(items.map((i) => ({ ...i, state: 'sent' as const })))).toBeUndefined();
  });

  it('makes no list on the phone when the business has lists and all are switched off', () => {
    const items = [entry('purchase', { wholesale_list_ref: 'ref-1', lines: [{ product_id: 'p1', wholesale_prices: [{ price_minor: 870 }] }] })];
    expect(withKeptPrices(copy([], { listsOff: true }), items)?.priceLists).toEqual([]);
  });

  it('of an item added on the phone stays under its temporary id after it was sent, until the item itself is read', () => {
    const added = { id: 'ref-item', unit_id: 'metre' } as Product;
    const item = entry('quick-add', { client_ref: 'ref-item', wholesale_list_id: 'w', wholesale_prices: [{ price_minor: 700 }] }, { state: 'sent' });
    item.entry!.newItem = added;
    expect(now(withKeptPrices(copy([list()]), [item]), undefined, 1_000, added)).toEqual([['Wholesale', 700]]);
  });
});

describe('the list prices go in', () => {
  it('is Wholesale, else the only one, else nobody guesses, as on the server', () => {
    expect(defaultList([{ name: 'Hotels' }, { name: 'WHOLESALE' }])?.name).toBe('WHOLESALE');
    expect(defaultList([{ name: 'Hotels' }])?.name).toBe('Hotels');
    expect(defaultList([{ name: 'Hotels' }, { name: 'Schools' }])).toBeUndefined();
    // A name that only looks like it is another list on the server too.
    expect(defaultList([{ name: 'Whole sale' }, { name: 'Schools' }])).toBeUndefined();
  });

  it('is the real one once the entry that made it was sent', () => {
    const sent = [entry('purchase', { wholesale_list_ref: 'ref-1' }, { state: 'sent' })];
    expect(listRefOf(sent[0]!)).toBe('ref-1');
    expect(realListId('ref-1', sent, [{ id: 'real', name: 'Wholesale' }])).toBe('real');
    expect(realListId('ref-1', [{ ...sent[0]!, state: 'queued' }], [{ id: 'real', name: 'Wholesale' }])).toBe('ref-1');
    expect(realListId('gone', sent, [{ id: 'real', name: 'Wholesale' }])).toBe('gone');
  });
});

describe('the price a sale takes from a list on the phone', () => {
  const l = list({ prices: [price(900), price(850, { min_qty: '10.000' }), price(500, { valid_from: '2026-12-29' }), price(400, { valid_to: '2026-12-27' }), price(80_000, { unit_id: 'roll' })] });
  it('is the largest quantity it reaches, in force today, in the unit it is sold in', () => {
    expect(resolvedHere(l, cable, undefined, 9_999, 1_000, today)).toMatchObject({ unit_price_minor: 900, price_source: 'list', price_list_id: 'w' });
    expect(resolvedHere(l, cable, undefined, 10_000, 1_000, today).unit_price_minor).toBe(850);
    expect(resolvedHere(l, cable, 'roll', 1_000, 100_000, today).unit_price_minor).toBe(80_000);
  });
  it('is the normal price where the list has none, and refused for a list that needs one', () => {
    const other = { ...cable, id: 'p2' };
    expect(resolvedHere(l, other, undefined, 1_000, 1_000, today)).toMatchObject({ unit_price_minor: 1_000, price_source: 'retail' });
    expect(hasNoPrice(resolvedHere({ ...l, strict: true }, other, undefined, 1_000, 1_000, today))).toBe(true);
  });
  it('is not offered while no list has a price that counts today', () => {
    expect(listsToOffer(undefined, today)).toEqual([]);
    expect(listsToOffer([list(), list({ id: 'x', prices: [price(1, { valid_from: '2026-12-29' }), price(2, { valid_to: '2026-12-27' })] })], today)).toEqual([]);
    expect(listsToOffer([list(), l], today)).toHaveLength(2);
  });
});

describe('a sale kept on the phone at a list', () => {
  const draft: Draft = { branchId: 'b1', method: 'cash', customerId: '', newBuyerName: '', newBuyerContact: '', dueDate: '', priceListId: 'w', lines: [{ ...newLine(cable), price: '900' }] };
  const listed = [resolvedHere(list({ prices: [price(900)] }), cable, undefined, 1_000, 1_000, today)];
  const kept = (over: object = {}) => offlineSale({ draft, clientSaleId: 'c-1', key: 'k', scope: 's', branchName: 'Test Shop', now: new Date('2026-12-28T10:00:00Z'), ...over });

  it('is no changed price, and goes with the list and the price charged', () => {
    expect(offlineProblem(draft, false, true, listed)).toBeNull();
    // Without the list the same price is one the seller may not type.
    expect(offlineProblem(draft, false, true)).toContain('you may not change prices');
    expect(kept({ listId: 'w', listed }).request).toMatchObject({ price_list_id: 'w', lines: [{ product_id: 'p1', unit_price_minor: 900 }] });
    expect(kept().request).not.toHaveProperty('price_list_id');
  });

  it('is held by a list that needs a price for every item', () => {
    const none = [resolvedHere(list({ strict: true }), cable, undefined, 1_000, 1_000, today)];
    expect(offlineProblem(draft, true, true, none)).toBe('A price list has no price for an item marked above.');
  });

  it('waits for the entry that makes its list, but never for one that was refused', () => {
    const makes = entry('purchase', { wholesale_list_ref: 'ref-1', lines: [] });
    const sale = { ...kept({ draft: { ...draft, priceListId: 'ref-1' }, listId: 'ref-1', listed }), occurredAt: '2026-12-28T10:00:00Z' };
    expect(sendable([makes, sale]).map((i) => i.id)).toEqual([makes.id]);
    expect(waitsOnWords(sale, [makes, sale])).toBe('Waits for the delivery with the wholesale prices to be sent first.');
    expect(sendable([{ ...makes, state: 'sent' }, sale]).map((i) => i.id)).toEqual([sale.id]);
    expect(sendable([{ ...makes, state: 'failed' }, sale]).map((i) => i.id)).toEqual([sale.id]);
    // Two entries that name the same new list never wait for each other.
    const second = entry('purchase', { wholesale_list_ref: 'ref-1', lines: [] });
    expect(sendable([makes, second])).toHaveLength(2);
  });
});

describe('reading the copy', () => {
  const me = (permissions: string[], caps = ['price_lists']) => ({ user_id: 'u', permissions: ['retail.sale.create', ...permissions], module_capabilities: { retail: caps }, branches: [{ id: 'b1', name: 'Test Shop' }] }) as unknown as Me;
  const source = (priceLists: CatalogueSource['priceLists']): CatalogueSource => ({ products: async () => ({ items: [cable] }), customers: async () => [], priceLists });
  const read = (who: Me, from: CatalogueSource, before?: Catalogue) => refreshCatalogue(from, who, 's', memoryStore(), new Date(), before);
  const lists = async () => ({ lists: [list({ prices: [price(900)] })], off: false });

  it('keeps the lists for whoever sets them, and for a seller only those opened to staff (issue #1808), while the business uses price lists', async () => {
    const held = copy([list({ prices: [price(900)] })]);
    const store: Me = { ...me([]), permissions: ['retail.stock.read'] };
    for (const [who, kept] of [[me(['retail.pricelist.manage']), 1], [me([]), 0], [store, undefined], [me(['retail.pricelist.manage'], []), undefined]] as const) {
      expect((await readPriceLists(source(lists), who))?.priceLists?.length).toBe(kept);
      expect((await read(who, source(lists), held)).priceLists?.length).toBe(kept);
    }
  });

  it('never waits for the lists, and at a cold start keeps the ones saved on the phone', async () => {
    const store = memoryStore();
    await store.putCatalogue('s', copy([list({ prices: [price(900)] })]));
    const asked = vi.fn(() => new Promise<never>(() => undefined));
    const c = await refreshCatalogue(source(asked), me(['retail.pricelist.manage']), 's', store, new Date(), null);
    expect(asked).not.toHaveBeenCalled();
    expect(now(c)).toEqual([['Wholesale', 900]]);
    expect(now(await store.catalogue('s') ?? null)).toEqual([['Wholesale', 900]]);
  });
});

describe('a change made on Price lists', () => {
  const item = (minor: number, over: object = {}) => ({ item: { ...price(minor), price_list_id: 'w', valid_from: today, status: 'current' as const, ...over } });
  const held = copy([list({ prices: [price(900, { valid_from: '2026-12-01' }), price(80_000, { unit_id: 'roll', valid_from: '2026-12-01' })] })]);

  it('is in the copy at once: a price put right, one from another day, and one ended', () => {
    const right = withListChange(held, item(850));
    expect([now(right), now(right, 'roll')]).toEqual([[['Wholesale', 850]], [['Wholesale', 80_000]]]);
    // Put right again the same day, also over one the phone had put in itself.
    expect(now(withListChange(right, item(840)))).toEqual([['Wholesale', 840]]);
    const mine = withSavedPrices(held, { price_list_id: 'w', prices: [{ product_id: 'p1', unit_id: 'metre', price_minor: 870 }] });
    expect(now(withListChange(mine, item(840)))).toEqual([['Wholesale', 840]]);
    // From another day: today is as it was.
    expect(now(withListChange(held, item(700, { valid_from: '2026-12-30', status: 'scheduled' })))).toEqual([['Wholesale', 900]]);
    // Stopped at once, and ended with today as its last day.
    expect(now(withListChange(right, item(850, { valid_to: '2026-12-27', status: 'ended' })))).toEqual([['Wholesale', 1_000]]);
    expect(now(withListChange(right, item(850, { valid_to: today })))).toEqual([['Wholesale', 850]]);
    expect(now(withListChange(held, item(700, { price_list_id: 'other' })))).toEqual([['Wholesale', 900]]);
  });

  it('leaves the price of today in place under one for a later day, also a price the phone put in itself', () => {
    const mine = withSavedPrices(held, { price_list_id: 'w', prices: [{ product_id: 'p1', unit_id: 'metre', price_minor: 870 }] });
    const on = (c: Catalogue, day: string, qty = 1_000) => { const l = c.priceLists?.[0]; return l && resolvedHere(l, cable, undefined, qty, 1_000, day).unit_price_minor; };
    const later = withListChange(mine, item(700, { id: 'later', valid_from: '2026-12-30', status: 'scheduled' }));
    expect(['2026-12-28', '2026-12-29', '2026-12-30', '2027-01-15'].map((d) => on(later, d))).toEqual([870, 870, 700, 700]);
    expect(later.priceLists?.[0]?.prices.filter((p) => p.unit_id === 'metre')).toEqual([expect.objectContaining({ price_minor: 870, valid_to: '2026-12-29' }), expect.objectContaining({ price_minor: 700 })]);
    // The sale kept with no network takes it, today and on the later day.
    const line = { ...newLine(cable), qty: '1' };
    for (const [day, minor] of [['2026-12-28', 870], ['2026-12-30', 700]] as const) {
      const l = later.priceLists?.[0];
      expect(l && resolvedHere(l, line.product, undefined, 1_000, 1_000, day)).toMatchObject({ unit_price_minor: minor, price_source: 'list' });
    }
    // The later one stopped before it began: today's goes on, as on the server (issue #1624, all cases in stopped-price.test.ts).
    const stopped = withListChange(later, item(700, { id: 'later', valid_from: '2026-12-30', valid_to: '2026-12-29', status: 'ended' }));
    expect(['2026-12-29', '2026-12-30'].map((d) => on(stopped, d))).toEqual([870, 870]);
    // From a larger quantity it is another price: neither touches the other.
    const more = withListChange(mine, item(600, { valid_from: '2026-12-30', min_qty: '50.000', status: 'scheduled' }));
    expect([on(more, '2026-12-30'), on(more, '2026-12-30', 50_000), on(more, today, 50_000)]).toEqual([870, 600, 870]);
    // With a last day of its own it ends nothing.
    const dated = withListChange(mine, item(700, { valid_from: '2026-12-30', valid_to: '2026-12-31', min_qty: '50.000', status: 'scheduled' }));
    expect([on(dated, '2026-12-31', 50_000), on(dated, '2027-01-01', 50_000)]).toEqual([700, 870]);
  });

  it('takes a list switched off away, and never offers one switched on without its prices', () => {
    const off = withListChange(held, { list: { id: 'w', name: 'Wholesale', active: false, current_items: 2 } });
    expect([off.priceLists, off.listsOff]).toEqual([[], true]);
    const on = withListChange(off, { list: { id: 'w', name: 'Wholesale', active: true, current_items: 2 } });
    expect([on.priceLists, on.listsOff]).toEqual([[], false]);
    expect(withListChange(copy([]), { list: { id: 'n', name: 'Hotels', active: true, current_items: 0 } }).priceLists?.map((l) => l.name)).toEqual(['Hotels']);
    expect(withListChange(held, { list: { id: 'w', name: 'Trade', active: true, strict: true, current_items: 2 } }).priceLists?.[0]).toMatchObject({ name: 'Trade', strict: true, prices: [{}, {}] });
    expect(withListChange(copy(), item(1)).priceLists).toBeUndefined();
  });
});

describe('an entry whose wholesale price was changed after it was made', () => {
  it('says the newer price stays, in the words for the person', () => {
    const answer = { id: 'd', wholesale: { price_list_id: 'w', prices: [{ description: 'Test Cable', unit: 'Metre', price_minor: 1_000, newer_kept: true }, { description: 'Test Cable', unit: 'Roll', newer_kept: true }, { description: 'Test Rope', unit: 'Metre', price_minor: 1 }] } };
    const sent = classifyEntry(201, answer, 'purchase');
    const item = entry('purchase', {}, { state: 'sent', ...(sent.kind === 'sent' ? { recorded: sent.recorded } : {}) });
    expect(sentWords(item)).toContain('Test Cable: the wholesale price for one metre stays UGX 1,000. It was changed after you typed yours. Test Cable: no wholesale price for one roll. It was taken off after you typed yours.');
    expect(sentWords(item)).not.toContain('Rope');
    expect(classifyEntry(201, { id: 'd' }, 'purchase')).toEqual({ kind: 'sent', recorded: { id: 'd', waiting: false } });
  });
});

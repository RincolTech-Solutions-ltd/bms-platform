import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { businessToday, daysBefore, type PriceListItem, type RetailApi } from '../api/retail';
import { createMockRetail } from '../api/retail-mock';
import { listPrice, savedPriceOf, withListChange, withSavedPrices, type SavedPriceList } from './price-lists';
import type { Catalogue } from './store';

// Issue #1624 (ADR-243 decision 13): what stopping a price before it starts leaves of the others. The cases of RetailStoppedPriceIT, from one
// file, on the phone's own copy of the lists, which hears each answer of the server, and on the mock that stands in for the server here.

vi.setConfig({ testTimeout: 30000 });

type Step = { add: string; from: number; to?: number; min?: string; price: number } | { end: string } | { stop: string; refused?: string };
interface Case { name: string; steps: Step[]; checks: [number, string, number | null][]; open: string[] }
const { cases } = JSON.parse(readFileSync('../fixtures/retail/price-list-stops-1624.json', 'utf8')) as { cases: Case[] };

const today = businessToday();
const day = (n: number) => daysBefore(today, -n);
const qtyMilli = (qty: string) => Number(qty) * 1000;
const priceIn = (list: SavedPriceList | undefined, item: { id: string; unit_id: string }, n: number, qty: string) =>
  (list && listPrice(list, item, item.unit_id, qtyMilli(qty), day(n))?.price_minor) ?? null;

async function shop() {
  const api: RetailApi = createMockRetail();
  await api.changeCapabilities({ price_lists: true }, (await api.capabilities()).version);
  const [bulb] = await api.listProducts({ query: 'P003' });
  const item = { id: bulb?.id ?? '', unit_id: (await api.getProduct(bulb?.id ?? '')).unit_id ?? '' };
  const list = await api.createPriceList({ name: 'Wholesale' });
  return { api, item, list: list.id ?? '' };
}
const copy = (id: string, prices: SavedPriceList['prices'] = []): Catalogue => ({ pricesAsOf: '', products: {}, customers: [], priceLists: [{ id, name: 'Wholesale', strict: false, prices }] });

describe('a price stopped', () => {
  it.each(cases.map((c) => [c.name, c] as const))('%s', async (_, c) => {
    const { api, item, list } = await shop();
    let phone = copy(list);
    const rows: Record<string, PriceListItem> = {};
    for (const step of c.steps) {
      let answer: PriceListItem;
      if ('add' in step) {
        answer = await api.addPriceListItem(list, {
          product_id: item.id, unit_id: item.unit_id, min_qty: step.min ?? '0', price_minor: step.price, valid_from: day(step.from), ...(step.to === undefined ? {} : { valid_to: day(step.to) }),
        });
        rows[step.add] = answer;
      } else {
        const row = rows['end' in step ? step.end : step.stop];
        const sent = api.endPriceListItem(list, row?.id ?? '', 'end' in step ? today : daysBefore(row?.valid_from ?? '', 1));
        if ('stop' in step && step.refused) {
          await expect(sent).rejects.toMatchObject({ code: step.refused });
          continue;
        }
        answer = await sent;
      }
      phone = withListChange(phone, { item: answer }, today);
    }
    const kept = (await api.listPriceListItems(list, { productId: item.id })).items ?? [];
    // A copy read now, and the one that heard each change as it was made.
    const read = copy(list, kept.map(savedPriceOf));
    for (const [n, qty, price] of c.checks) {
      expect([priceIn(read.priceLists?.[0], item, n, qty), priceIn(phone.priceLists?.[0], item, n, qty)], `${qty} on day ${n}`).toEqual([price, price]);
    }
    const open = Object.entries(rows).filter(([, row]) => kept.some((k) => k.id === row.id && !k.valid_to)).map(([name]) => name);
    expect(open).toEqual(c.open);
  });

  it('gives back the open end of a price Buy stock saved on the phone, and of one read before it was stopped', async () => {
    const { api, item, list } = await shop();
    const saved = withSavedPrices(copy(list), { price_list_id: list, prices: [{ product_id: item.id, unit_id: item.unit_id, price_minor: 900 }] });
    const first = await api.addPriceListItem(list, { product_id: item.id, unit_id: item.unit_id, price_minor: 900 });
    const later = await api.addPriceListItem(list, { product_id: item.id, unit_id: item.unit_id, price_minor: 800, valid_from: day(10) });
    const read = copy(list, ((await api.listPriceListItems(list, { productId: item.id })).items ?? []).map(savedPriceOf));
    expect(read.priceLists?.[0]?.prices.find((p) => p.price_minor === 900)).toMatchObject({ valid_to: day(9), ended_by: later.id });
    const stopped = await api.endPriceListItem(list, later.id ?? '', day(9));
    for (const before of [withListChange(saved, { item: later }, today), read]) {
      const after = withListChange(before, { item: stopped }, today).priceLists?.[0];
      expect([9, 10, 300].map((n) => priceIn(after, item, n, '1'))).toEqual([900, 900, 900]);
      // Told twice it changes nothing more.
      expect(withListChange(copy(list, after?.prices), { item: stopped }, today).priceLists?.[0]?.prices).toEqual(after?.prices);
    }
    expect(first.ended_by_item_id).toBeUndefined();
  });

  it('leaves a last day kept on a phone from before, which has no name, as chosen', async () => {
    const { api, item, list } = await shop();
    const later = await api.addPriceListItem(list, { product_id: item.id, unit_id: item.unit_id, price_minor: 800, valid_from: day(10) });
    const old = copy(list, [{ product_id: item.id, unit_id: item.unit_id, min_qty: '0.000', price_minor: 900, valid_from: today, valid_to: day(9) }, savedPriceOf(later)]);
    const after = withListChange(old, { item: await api.endPriceListItem(list, later.id ?? '', day(9)) }, today).priceLists?.[0];
    expect([9, 10].map((n) => priceIn(after, item, n, '1'))).toEqual([900, null]);
  });
});

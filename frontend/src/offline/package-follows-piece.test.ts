import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { businessToday, daysBefore, type Product, type ResolvedLine, type RetailApi } from '../api/retail';
import { createMockRetail } from '../api/retail-mock';
import { resolvedHere, savedPriceOf, type SavedPriceList } from './price-lists';

// Issue #1621 (ADR-246): a package with no price of its own in a list follows the price of the single unit. The cases of
// RetailPackageFollowsPieceIT, from one file, on the phone's own copy of the lists and on the mock that stands in for the server here.

vi.setConfig({ testTimeout: 30000 });

type Unit = 'piece' | 'roll';
interface Check { in: Unit; qty: string; price?: number; source: 'list' | 'retail' | 'refused'; each?: number }
interface Case { name: string; size?: string; roll_retail?: number; piece_retail?: number; strict?: boolean; resize?: string; prices: { in: Unit; price: number; min?: string; day?: number }[]; checks: Check[] }
const { cases } = JSON.parse(readFileSync('../fixtures/retail/package-follows-piece-1621.json', 'utf8')) as { cases: Case[] };

const today = businessToday();
const PIECE = 6_000;
const said = (l: ResolvedLine | undefined): Omit<Check, 'in' | 'qty'> => (l?.problem === 'no_price_in_list' ? { source: 'refused' }
  : { price: l?.unit_price_minor, source: l?.price_source as 'list' | 'retail', ...(l?.piece_price_minor === undefined ? {} : { each: l.piece_price_minor }) });

let api: RetailApi;
let units: Record<Unit, string>;
let category: string;
beforeAll(async () => {
  api = createMockRetail();
  await api.changeCapabilities({ price_lists: true, units: true }, (await api.capabilities()).version);
  category = (await api.listCategories())[0]?.id ?? '';
  units = { piece: (await api.createUnit('Test piece')).id ?? '', roll: (await api.createUnit('Test roll')).id ?? '' };
});

async function shop(c: Case, n: number): Promise<{ item: Product; list: SavedPriceList }> {
  const made = await api.createProduct({ description: `Test cable ${n}`, category_id: category, unit_id: units.piece, cost_minor: 1, sell_minor: c.piece_retail ?? PIECE });
  const id = made.id ?? '';
  const pack = await api.addPack(id, { unit_id: units.roll, factor: c.size ?? '100', ...(c.roll_retail === undefined ? {} : { sell_minor: c.roll_retail }) });
  const list = await api.createPriceList({ name: `Test list ${n}`, strict: c.strict === true });
  for (const p of c.prices) {
    await api.addPriceListItem(list.id ?? '', { product_id: id, unit_id: units[p.in], min_qty: p.min ?? '0', price_minor: p.price, valid_from: daysBefore(today, -(p.day ?? 0)) });
  }
  if (c.resize) await api.updatePack(id, units.roll, pack.version ?? 1, { factor: c.resize, active: true });
  const rows = (await api.listPriceListItems(list.id ?? '', { productId: id })).items ?? [];
  return { item: await api.getProduct(id), list: { id: list.id ?? '', name: list.name ?? '', strict: c.strict === true, prices: rows.map(savedPriceOf) } };
}

describe('a package with no price of its own in the list', () => {
  it.each(cases.map((c, n) => [c.name, c, n] as const))('%s', async (_, c, n) => {
    const { item, list } = await shop(c, n);
    const pack = item.packs?.[0];
    const answer = await api.resolvePrices({ price_list_id: list.id, lines: c.checks.map((k) => ({ product_id: item.id ?? '', qty: k.qty, ...(k.in === 'roll' ? { unit_id: units.roll } : {}) })) });
    c.checks.forEach((k, i) => {
      const { in: unit, qty, ...expected } = k;
      const own = c.piece_retail ?? PIECE;
      const normal = unit === 'piece' ? own : c.roll_retail ?? Math.round(own * Number(pack?.factor));
      const here = resolvedHere(list, item, unit === 'roll' ? units.roll : undefined, Number(qty) * 1000, normal, today);
      expect([said(here), said(answer.lines?.[i])], `${qty} ${unit}`).toEqual([expected, expected]);
      // How a price that follows is made is said with it, and its quantity is one of pieces, so no quantity of packages is named.
      if (k.each !== undefined && k.source === 'list') expect([here, answer.lines?.[i]].map((l) => [Number(l?.pieces), l?.break_min_qty])).toEqual([[Number(pack?.factor), '0.000'], [Number(pack?.factor), '0.000']]);
    });
  });
});

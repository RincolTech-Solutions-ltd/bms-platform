import { showWhen } from '../api/business-day';
import type { Me } from '../api/client';
import type { Customer, Product, ResolvedLine, SaleRequest } from '../api/retail';
import { filterItems } from '../app/ui/itemFilter';
import { qtyString } from '../areas/staff/retail/maths';
import { branchesWhere, canSeeCost, sellingBranches } from '../areas/staff/retail/permissions';
import { baseQtyMilli, chosenPack } from '../areas/staff/retail/units-state';
import { defaultPrice, lineFigures, type Draft } from '../areas/staff/retail/sale-state';
import { hasNoPrice } from '../areas/staff/retail/price-state';
import { provisionalNumber, type OutboxItem } from './outbox';
import { keepsPriceLists, listsFor, type SavedPriceList } from './price-lists';
import type { Catalogue, OfflineStore } from './store';

// The catalogue copy and the offline sale (issue #458, ADR-067 decisions 2 and 3): what is fetched for the person's selling
// branches, how the sale screen searches it with no network, what stops an offline sale, and the request it queues. The
// price on every line is sent as charged, so the server records what the customer paid.

/** Refreshed at most this often while online. */
export const REFRESH_EVERY_MS = 15 * 60 * 1000;

/** The branches the person may sell at, from the profile (a store or a branch that keeps no goods never sells). */
export function sellingBranchesOf(me: Me): { id: string; name: string }[] {
  return sellingBranches(branchesWhere(me, 'retail.sale.create'), undefined)
    .filter((b): b is typeof b & { id: string } => Boolean(b.id))
    .map((b) => ({ id: b.id, name: b.name ?? '' }));
}

export interface CatalogueSource {
  /** One page of the active items of a branch, with their stock there, and the server's Date header when it has one. */
  products(branchId: string, cursor?: string): Promise<{ items?: Product[]; next_cursor?: string; serverTime?: string }>;
  customers(): Promise<Customer[]>;
  /** The price lists switched on, each with its prices, and whether every list of the business is switched off (issue #1613). */
  priceLists?(): Promise<{ lists: SavedPriceList[]; off: boolean }>;
}

/**
 * Fetches the whole copy, then writes it at once, so a refresh cut half way leaves the last full copy in place. The prices
 * are as of the server's time (its Date header on the first page), not the phone's, so the server can tell a phone clock
 * that is behind (ADR-067 decision 6); the phone's time is used only when the server sent none. The price lists (issue #1613) are read after
 * it, on their own (readPriceLists), so the items never wait for them: the ones in `before`, the copy now held, or else in the copy
 * saved on the phone, stay with it.
 */
export async function refreshCatalogue(source: CatalogueSource, me: Me, scope: string, store: OfflineStore, now: Date, before?: Catalogue | null): Promise<Catalogue> {
  const products: Record<string, Product[]> = {};
  let serverTime: string | undefined;
  for (const b of sellingBranchesOf(me)) {
    const rows: Product[] = [];
    let cursor: string | undefined;
    do {
      const page = await source.products(b.id, cursor);
      serverTime ??= serverIso(page.serverTime);
      rows.push(...(page.items ?? []));
      cursor = page.next_cursor;
    } while (cursor);
    products[b.id] = rows;
  }
  let customers: Customer[] = [];
  try {
    customers = await source.customers();
  } catch {
    // A person who may not read buyers sells without naming one.
  }
  let priced: Pick<Catalogue, 'priceLists' | 'listsOff'> = {};
  if (keepsPriceLists(me)) {
    const kept = before ?? (await store.catalogue(scope).catch(() => null));
    if (kept?.priceLists) priced = { priceLists: listsFor(me, kept.priceLists), listsOff: kept.listsOff };
  }
  const catalogue: Catalogue = { pricesAsOf: serverTime ?? now.toISOString(), readAt: now.getTime(), products, customers, ...priced };
  await store.putCatalogue(scope, catalogue);
  await store.putProfile(scope, me);
  return catalogue;
}

/**
 * The copy without the buying prices for a person who may not see them (issue #1652, ADR-247), and without the price lists they may not
 * have (issue #1808), or `copy` itself when it holds none: a copy read while they were allowed keeps nothing of it once they are not.
 */
export function withoutHiddenCosts(held: Catalogue, me: Pick<Me, 'permissions' | 'module_capabilities'>): Catalogue {
  const lists = listsFor(me, held.priceLists);
  const { priceLists: _lists, listsOff: _off, ...rest } = held;
  const copy: Catalogue = lists === held.priceLists ? held : { ...rest, ...(lists ? { priceLists: lists, listsOff: held.listsOff } : {}) };
  if (canSeeCost(me) || !Object.values(copy.products).some((rows) => rows.some((p) => p.cost_minor !== undefined))) return copy;
  const products = Object.fromEntries(Object.entries(copy.products).map(([branch, rows]) => [branch, rows.map(({ cost_minor: _cost, ...p }) => p)]));
  return { ...copy, products };
}

/** The price lists for whoever keeps them on the phone (issue #1613); undefined for anyone else. A list that cannot be read whole rejects. */
export async function readPriceLists(source: CatalogueSource, me: Me): Promise<Pick<Catalogue, 'priceLists' | 'listsOff'> | undefined> {
  if (!source.priceLists || !keepsPriceLists(me)) return undefined;
  const { lists, off } = await source.priceLists();
  // A seller keeps only those opened to staff (issue #1808), as the server answers them.
  return { priceLists: listsFor(me, lists), listsOff: off };
}

/**
 * The copy on the phone with the new items added on the phone (issue #1055, ADR-151): each new item still waiting to be sent,
 * or refused, shows at once in every saved list under its temporary id, so it can be sold and bought before the server has
 * it. One the server took stays under its temporary id until the next refresh brings the real item, which the server
 * names from the temporary id in the meantime.
 */
export function withNewItems(catalogue: Catalogue | null, items: OutboxItem[], sentOnly = false): Catalogue | null {
  if (!catalogue) return catalogue;
  const added = newItemsOf(items, Object.values(catalogue.products).flat(), sentOnly);
  if (added.length === 0) return catalogue;
  const products: Record<string, Product[]> = {};
  for (const [branch, rows] of Object.entries(catalogue.products)) products[branch] = withAdded(rows, added) ?? rows;
  return { ...catalogue, products };
}

/**
 * The item of `list` that an item added on the phone became once it was sent. A Quick add sent by an app from before issue #1597 was kept
 * without the server's id: it is known by the code the server gave it, which no other item of the business has.
 */
export function realItemOf(item: OutboxItem, list: Product[]): Product | undefined {
  if (item.state !== 'sent') return undefined;
  const id = item.recorded?.id;
  const code = item.entry?.newItem?.code?.toLowerCase();
  return list.find((p) => (id ? p.id === id : code !== undefined && p.code?.toLowerCase() === code));
}

/**
 * The new items added on the phone (issue #1055), as `list` does not hold them yet (a sent one, until it holds the real item).
 * `sentOnly`, online: only those the server already has, so an online save never names one it does not know yet.
 */
export function newItemsOf(items: OutboxItem[], list: Product[] = [], sentOnly = false): Product[] {
  return items
    .filter((i) => (i.entry?.kind === 'item' || i.entry?.kind === 'quick-add') && i.entry.newItem && i.state !== 'discarded' && (!sentOnly || i.state === 'sent'))
    .filter((i) => !realItemOf(i, list))
    .map((i) => i.entry?.newItem as Product)
    .filter((n) => !list.some((p) => p.id === n.id));
}

/** `rows` with the new items first, or `rows` itself when there are none (undefined stays undefined). */
export function withAdded(rows: Product[] | undefined, added: Product[]): Product[] | undefined {
  return rows === undefined || added.length === 0 ? rows : [...added, ...rows];
}

/**
 * The copy with what a branch holds of these items as the server has just answered it (issue #1603). Only how many there are: the copy's
 * prices are all of one time, `pricesAsOf`, which goes with an offline sale, so a newer price comes with the next whole copy.
 */
export function withQuantities(catalogue: Catalogue, branchId: string, rows: Product[]): Catalogue {
  const newer = new Map(rows.map((r) => [r.id, r]));
  const products = (catalogue.products[branchId] ?? []).map((p) => {
    const row = newer.get(p.id);
    return row ? { ...p, qty: row.qty, negative: row.negative, reserved_qty: row.reserved_qty, low_stock_level: row.low_stock_level } : p;
  });
  return rows.length === 0 || !catalogue.products[branchId] ? catalogue : { ...catalogue, products: { ...catalogue.products, [branchId]: products } };
}

/** An HTTP Date header as an ISO time, or undefined when absent or unreadable. */
export function serverIso(date: string | null | undefined): string | undefined {
  if (!date) return undefined;
  const at = Date.parse(date);
  return Number.isNaN(at) ? undefined : new Date(at).toISOString();
}

/** The items found by the one item search (`filterItems`, issue #1548), the server's rule too: name, category, other names, code. */
export const findItems = (items: Product[], term: string): Product[] =>
  filterItems(items, term, (p) => [p.description ?? '', p.code ?? '', p.category ?? ''], (p) => p.also_called);

/** The items of a branch found by {@link findItems}. */
export function searchCatalogue(catalogue: Catalogue | null, branchId: string, term: string, limit = 50): Product[] {
  return findItems(catalogue?.products[branchId] ?? [], term).slice(0, limit);
}

/**
 * Every item saved on the phone, for a form kept offline (issue #812) and the Items page (issue #1597): the branch's list when the
 * phone has one, otherwise every saved branch's items once each (Buy stock names no branch; a store sells nothing, so has no list
 * of its own; All shops is no one shop).
 */
export function savedItems(catalogue: Catalogue | null, branchId: string | undefined): Product[] {
  if (!catalogue) return [];
  const own = branchId ? catalogue.products[branchId] : undefined;
  if (own) return own;
  const once = new Map<string, Product>();
  // Another branch's stock figure is not this branch's, so the merged list carries none.
  for (const rows of Object.values(catalogue.products)) for (const p of rows) if (p.id && !once.has(p.id)) once.set(p.id, { ...p, qty: undefined });
  return [...once.values()];
}

/** The first items of {@link savedItems} found by the one item search. */
export function searchSaved(catalogue: Catalogue | null, branchId: string | undefined, term: string, limit = 50): Product[] {
  return findItems(savedItems(catalogue, branchId), term).slice(0, limit);
}

/** When the phone read its copy, by its own clock as far as it is known (issue #1508); 0 with no copy. */
export const copyReadAt = (copy: Pick<Catalogue, 'pricesAsOf' | 'readAt'> | null | undefined): number => copy?.readAt ?? (Date.parse(copy?.pricesAsOf ?? '') || 0);

/** "Prices as of 22 Oct 2026, 09:14", on the business's clock. */
export function pricesAsOfWords(pricesAsOf: string | undefined): string {
  return pricesAsOf ? `Prices as of ${showWhen(pricesAsOf)}` : 'No prices saved on this phone yet. Go online once to save them.';
}

/**
 * What stops an offline sale, or null. Stock on the phone is only as fresh as the copy, so too little stock does not stop
 * it: the server records the sale and flags the stock. A credit sale needs the server. The price rules are those of an
 * online sale (ADR-067 decision 11): the price saved on this phone, or another typed by a holder of retail.price.override
 * (`canType`) with a reason. `listed` (issue #1613): the price of each line in the list chosen, from the copy on the phone.
 */
export function offlineProblem(draft: Draft, canType = false, reasonsAsked = true, listed?: readonly ResolvedLine[]): string | null {
  if (draft.lines.length === 0) return 'Add at least one item.';
  if (draft.method === 'credit') return 'A credit sale needs the internet. Choose cash, mobile money or bank.';
  for (const [i, l] of draft.lines.entries()) {
    const f = lineFigures(l);
    if (f === null) return 'Check the quantity and price on each item.';
    const pack = chosenPack(l.product, l.unitId);
    if (pack && baseQtyMilli(f.qtyMilli, pack.factor) === null) return 'A quantity does not convert exactly to single items. Change it.';
    if (hasNoPrice(listed?.[i])) return 'A price list has no price for an item marked above.';
    if (f.priceMinor !== (listed?.[i]?.unit_price_minor ?? defaultPrice(l.product, l.unitId))) {
      if (!canType) return `Use the price saved on this phone for ${l.product.description ?? 'each item'}: you may not change prices.`;
      // ADR-148: with the Owner's require_change_reasons off, no reason is needed; the server keeps "Sold at another price".
      if (reasonsAsked && (l.reason ?? '').trim().length < 5) return `Say why the price of ${l.product.description ?? 'an item'} is changed (at least 5 characters).`;
    }
  }
  return null;
}

/**
 * A request whose answer was lost may be kept on the phone and sent later, except a credit sale: the buyer's limit is checked
 * only online and the server refuses a credit sale recorded offline, so it is only tried again (ADR-067 decision 1).
 */
export function mayKeepOnPhone(sent: { body: SaleRequest } | undefined): boolean {
  return sent?.body.payment_method !== 'credit';
}

/** The request of a sale that a form keeps on the phone while it waits for its answer, as that form sent it: without what the outbox adds. */
export function sentOnline(request: SaleRequest): SaleRequest {
  const { occurred_at: _at, recorded_offline: _offline, prices_as_of: _prices, ...sent } = request;
  return sent;
}

/** The outbox item of an offline sale: every line priced as charged, the client sale id and the time it happened. */
export function offlineSale(args: {
  draft: Draft;
  clientSaleId: string;
  key: string;
  scope: string;
  branchName: string;
  pricesAsOf?: string;
  buyerName?: string;
  /** The phone typed for the receipt of a sale paid now (issue #760), kept with the name. */
  buyerContact?: string;
  /** An online request whose answer was lost: it goes as it was sent, dated when it was sent (ADR-067 decision 5). */
  sent?: { body: SaleRequest; at: string };
  /** ADR-122: where the phone was, sent with the sale; a request already sent keeps its own. */
  location?: SaleRequest['location'];
  /** Issue #1613: the price list the sale takes, from the copy on the phone, and the price of each line in it. */
  listId?: string;
  listed?: readonly ResolvedLine[];
  now: Date;
}): OutboxItem {
  const { draft, clientSaleId, key, scope, branchName, pricesAsOf, now, sent } = args;
  if (!mayKeepOnPhone(sent)) throw new Error('A credit sale cannot be kept on this phone. Try again when online.');
  const occurredAt = sent?.at ?? now.toISOString();
  const lines = draft.lines.map((l, i) => {
    const f = lineFigures(l);
    if (!f) throw new Error('invalid line');
    const pack = chosenPack(l.product, l.unitId);
    const typed = f.priceMinor !== (args.listed?.[i]?.unit_price_minor ?? defaultPrice(l.product, l.unitId)) && (l.reason ?? '').trim() !== '';
    return {
      request: {
        product_id: l.product.id ?? '',
        qty: qtyString(f.qtyMilli),
        unit_price_minor: f.priceMinor,
        ...(pack ? { unit_id: pack.unit_id } : {}),
        ...(typed ? { price_override_reason: (l.reason ?? '').trim() } : {}),
      },
      shown: { description: `${l.product.description ?? ''}${pack ? ` (${pack.unit ?? ''})` : ''}`, qty: qtyString(f.qtyMilli), unitPriceMinor: f.priceMinor, totalMinor: f.totalMinor },
    };
  });
  const buyer = args.buyerName?.trim();
  const contact = args.buyerContact?.trim();
  const delivery = { occurred_at: occurredAt, recorded_offline: true, ...(pricesAsOf ? { prices_as_of: pricesAsOf } : {}) };
  const request: SaleRequest = sent ? { ...sent.body, client_sale_id: clientSaleId, ...delivery } : {
    branch_id: draft.branchId,
    payment_method: draft.method,
    ...(draft.customerId ? { customer_id: draft.customerId } : {}),
    ...(args.listId ? { price_list_id: args.listId } : {}),
    ...(!draft.customerId && buyer ? { buyer_name: buyer } : {}),
    ...(!draft.customerId && contact ? { buyer_contact: contact } : {}),
    lines: lines.map((l) => l.request),
    client_sale_id: clientSaleId,
    ...delivery,
    ...(args.location ? { location: args.location } : {}),
  };
  return {
    id: clientSaleId,
    scope,
    key,
    request,
    occurredAt,
    branchId: draft.branchId,
    branchName,
    method: draft.method,
    totalMinor: lines.reduce((sum, l) => sum + l.shown.totalMinor, 0),
    lines: lines.map((l) => l.shown),
    provisionalNo: provisionalNumber(clientSaleId),
    state: 'queued',
    attempts: 0,
    nextAttemptAt: Math.min(now.getTime(), Date.now()),
    ...(sent ? { lost: true } : {}),
  };
}

import type {
  Customer, CustomerGroup, PriceFloorCheckResult, PriceList, PriceListItem, ProfitBand, ProfitBandSet, ProfitBands, PriceResolution, ResolvedLine, RetailApi, WholesalePrice, WholesaleSaved,
} from './retail';
import { filterItems } from '../app/ui/itemFilter';
import { asksProfit } from '../areas/staff/retail/profit-bands-state';
import { baseQtyMilli, packPriceFromPiece, packPriceMinor } from '../areas/staff/retail/units-state';

// Fabricated price lists, items and customer groups for VITE_RETAIL_MOCK and for tests (ADR-033, issue #195): the
// REAL snake_case shapes of docs/sdd/07-api-design.md section 7.11.20, held in memory, with the server's rules in
// small: the largest quantity break not above the quantity, valid on the date; an open ended price takes over from
// the current one; no overlap. Nothing here is real. Quantities are decimal strings, money integer minor units.

export interface PricingEnv {
  /** The price_lists capability of this mock instance; every route answers 404 capability_not_enabled while it is off. */
  on: () => boolean;
  today: () => string;
  nextId: (prefix: string) => string;
  delay: <T>(value: T) => Promise<T>;
  run: <T>(fn: () => T) => Promise<T>;
  refuse: (status: number, code: string, detail: string, extra?: Record<string, unknown>) => never;
  customer: (id: string) => Customer | undefined;
  /** The buyers in a group. */
  customerCount: (groupId: string) => number;
  /** The retail price of an item per base unit, its base unit's id and its description (undefined: no such item). */
  product: (id: string) => { sellMinor: number; unitId: string; code: string; description: string; unit: string } | undefined;
  /** The item's cost per piece (issue #1022: the minimum profit floor is judged against it, never shown to the caller). */
  cost: (id: string) => number;
  /** The item's category id (issue #1064: a category may use a named band set). */
  category?: (id: string) => string | undefined;
  /** A pack of the item, its unit name and how many base units it holds (issue #1022). */
  pack: (productId: string, unitId: string) => { unit: string; factor: string; sellMinor?: number } | undefined;
}

export type PricingMock = Pick<
  RetailApi,
  | 'listPriceLists' | 'openWholesaleList' | 'setWholesalePrices' | 'checkWholesalePrices' | 'createPriceList' | 'updatePriceList' | 'listPriceListItems' | 'addPriceListItem' | 'endPriceListItem'
  | 'listCustomerGroups' | 'createCustomerGroup' | 'updateCustomerGroup' | 'resolvePrices'
  | 'profitBands' | 'changeProfitBands' | 'checkPriceFloor'
> & {
  /**
   * The list and break a line takes, for the mock's sale: undefined when no list applies or none has a price. `piece`: the price of the
   * item's own unit that a package without one follows, times how many it holds (issue #1621).
   */
  resolveFor: (customerId: string | undefined, listId: string | undefined, productId: string, unitId: string | undefined, qty: string, date: string) => { price: number; list: PriceList; minQty: string; piece?: { minor: number; holds: string } } | undefined;
  /** Issue #1613 (ADR-243): the list prices go in, as WholesalePriceService.open: the named one, else Wholesale made on first use, else the only one on. */
  wholesaleList: (listId?: string) => PriceList;
  /** Issue #1613: saves the prices of one item in a list from today, or takes them off. */
  setWholesale: (list: PriceList, productId: string, prices: WholesalePrice[]) => WholesaleSaved;
  /** Refuses a chosen list that is switched off or not there. */
  listChosen: (listId: string | undefined) => void;
};

const milli = (text: string): number => Math.round(Number(text) * 1000);
const three = (text: string | undefined): string => (Math.round(Number(text ?? '0') * 1000) / 1000).toFixed(3);
const lineTotal = (price: number, qtyMilli: number): number => Number((BigInt(price) * BigInt(qtyMilli) + 500n) / 1000n);
const dayBefore = (date: string): string => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
};

export function createPricingMock(env: PricingEnv): PricingMock {
  const lists: PriceList[] = [];
  const items: PriceListItem[] = [];
  const sentPrices = new Map<string, { text: string; answer: WholesaleSaved }>();
  const groups: CustomerGroup[] = [];
  // Issue #1022, ADR-020 decision 5 as amended: the owner's minimum profit bands, empty meaning today's rule
  // (strictly above cost). A real business edits this list in Retail settings; the mock keeps it in memory.
  let bands: ProfitBand[] = [];
  let bandSets: ProfitBandSet[] = [];
  let bandsVersion = 1;
  const ownSet = (priceListId: string | undefined) => bandSets.find((s) => priceListId !== undefined && s.price_list_ids?.includes(priceListId) && asksProfit(s));
  /**
   * Issue #1064: the bands a line uses, as bms_retail_profit_band_set_in resolves them: the item's category's set, else the general
   * bands. A price list uses its own set, and one without is held to the cost (issue #1787).
   */
  const bandsFor = (category: string | undefined, priceListId: string | undefined): ProfitBand[] => {
    const set = priceListId ? ownSet(priceListId) ?? { bands: [{ from_cost_minor: 0, min_profit_minor: 0 }] }
      : category ? bandSets.find((s) => s.category_ids?.includes(category)) : undefined;
    return set ? set.bands ?? [] : bands;
  };
  /** The floor for a cost per piece: the largest band at or below it, else undefined (no band for this cost). */
  const floorFor = (costMinor: number, category: string | undefined, priceListId?: string): number | undefined => {
    const hit = [...bandsFor(category, priceListId)].filter((b) => b.from_cost_minor <= costMinor).sort((a, b) => b.from_cost_minor - a.from_cost_minor)[0];
    return hit ? costMinor + hit.min_profit_minor : undefined;
  };
  const gate = <T>(fn: () => T): Promise<T> => env.run(() => (env.on() ? fn() : env.refuse(404, 'capability_not_enabled', 'This feature is not switched on for your business.')));
  const stale = (row: { version?: number }, version: number) => {
    if ((row.version ?? 1) !== version) env.refuse(409, 'version_conflict', 'This was changed by someone else. Reload and try again.');
  };
  const statusOf = (i: PriceListItem): 'scheduled' | 'current' | 'ended' =>
    i.valid_to && (i.valid_to < env.today() || i.valid_to < (i.valid_from ?? '')) ? 'ended' : (i.valid_from ?? '') > env.today() ? 'scheduled' : 'current';
  const withStatus = (i: PriceListItem): PriceListItem => ({ ...i, status: statusOf(i) });
  const counted = (l: PriceList): PriceList => {
    const live = items.filter((i) => i.price_list_id === l.id && statusOf(i) !== 'ended');
    return { ...l, current_items: live.length, current_products: new Set(live.map((i) => i.product_id)).size, prices_today: live.filter((i) => statusOf(i) === 'current').length };
  };
  const grouped = (g: CustomerGroup): CustomerGroup => ({ ...g, customer_count: env.customerCount(g.id ?? ''), ...(g.price_list_id ? { price_list: lists.find((l) => l.id === g.price_list_id)?.name } : {}) });
  const active = (id: string | undefined): PriceList | undefined => lists.find((l) => l.id === id && l.active);

  /** The row of a list for so many thousandths of a unit on a day. */
  const rowFor = (list: PriceList, productId: string, unitId: string | undefined, qtyMilli: number, date: string): PriceListItem | undefined => items
    .filter((i) => i.price_list_id === list.id && i.product_id === productId && i.unit_id === unitId && milli(i.min_qty ?? '0') <= qtyMilli && (i.valid_from ?? '') <= date && (!i.valid_to || i.valid_to >= date))
    .sort((a, b) => milli(b.min_qty ?? '0') - milli(a.min_qty ?? '0'))[0];
  /** The single unit's row that a package with no row of its own goes by (issue #1621). */
  const pieceRow = (list: PriceList, productId: string, unitId: string | undefined, qty: string, date: string): PriceListItem | undefined => {
    const pieces = unitId ? baseQtyMilli(milli(qty), env.pack(productId, unitId)?.factor) : null;
    return pieces === null ? undefined : rowFor(list, productId, env.product(productId)?.unitId, pieces, date);
  };
  const retailOf = (p: { sellMinor: number }, pack: { factor: string; sellMinor?: number } | undefined): number => (pack ? pack.sellMinor ?? packPriceMinor(p.sellMinor, pack.factor) : p.sellMinor);

  const resolveFor: PricingMock['resolveFor'] = (customerId, listId, productId, unitId, qty, date) => {
    const customer = customerId ? env.customer(customerId) : undefined;
    const group = groups.find((g) => g.id === customer?.customer_group_id && g.active);
    const list = active(listId) ?? active(customer?.price_list_id) ?? active(group?.price_list_id);
    if (!list) return undefined;
    const p = env.product(productId);
    const hit = rowFor(list, productId, unitId ?? p?.unitId, milli(qty), date);
    if (hit) return { price: hit.price_minor ?? 0, list, minQty: three(hit.min_qty) };
    const piece = pieceRow(list, productId, unitId, qty, date);
    const pack = unitId ? env.pack(productId, unitId) : undefined;
    if (!p || !piece || !pack) return undefined;
    const minor = piece.price_minor ?? 0;
    const price = packPriceFromPiece(minor, pack.factor, retailOf(p, pack));
    return price === null ? undefined : { price, list, minQty: '0.000', piece: { minor, holds: three(pack.factor) } };
  };

  const listChosen: PricingMock['listChosen'] = (listId) => {
    if (listId && !active(listId)) env.refuse(422, 'validation_failed', 'No such price list, or it is switched off.', { errors: [{ field: 'price_list_id', code: 'unknown_price_list', message: 'No such price list, or it is switched off.' }] });
  };

  const add = (name: string, strict: boolean): PriceList => {
    const l: PriceList = { id: env.nextId('d'), name, currency: 'UGX', strict, active: true, staff_may_use: name.toLowerCase() === 'wholesale', current_items: 0, current_products: 0, version: 1 };
    lists.push(l);
    return l;
  };
  const wholesaleList: PricingMock['wholesaleList'] = (listId) => {
    if (lists.length === 0) return add('Wholesale', false);
    const on = lists.filter((l) => l.active);
    const list = listId ? on.find((l) => l.id === listId) : on.find((l) => l.name?.toLowerCase() === 'wholesale') ?? (on.length === 1 ? on[0] : undefined);
    return list ?? env.refuse(422, 'validation_failed', 'Choose the price list the wholesale prices go in.', { errors: [{ field: 'wholesale_list_id', code: 'unknown_price_list', message: 'Choose the price list the wholesale prices go in.' }] });
  };
  const setWholesale: PricingMock['setWholesale'] = (list, productId, prices) => {
    const p = env.product(productId);
    if (!p) return env.refuse(422, 'validation_failed', 'No such product.');
    const today = env.today();
    const saved = prices.map((x) => {
      const unitId = x.unit_id ?? p.unitId;
      const unit = unitId === p.unitId ? p.unit : env.pack(productId, unitId)?.unit ?? p.unit;
      const at = items.findIndex((i) => i.price_list_id === list.id && i.product_id === productId && i.unit_id === unitId && milli(i.min_qty ?? '0') === 0 && statusOf(i) !== 'ended');
      const now = at < 0 ? undefined : items[at];
      if (now && ((now.valid_to && now.valid_to > today) || statusOf(now) === 'scheduled')) env.refuse(422, 'price_item_dated', `The wholesale price of ${p.description} has dates. Change it on Price lists.`);
      const row = { product_id: productId, description: p.description, unit_id: unitId, unit };
      if (!x.clear && now && !now.valid_to && now.price_minor === x.price_minor) return { ...row, price_minor: x.price_minor };
      if (now) now.valid_to = dayBefore(today);
      if (x.clear) return row;
      items.push({ id: env.nextId('f'), price_list_id: list.id, product_id: productId, code: p.code, description: p.description, unit_id: unitId, unit, min_qty: '0.000', price_minor: x.price_minor, valid_from: today, status: 'current' });
      return { ...row, price_minor: x.price_minor };
    });
    return { price_list_id: list.id, price_list: list.name, prices: saved };
  };

  return {
    resolveFor,
    listChosen,
    wholesaleList,
    setWholesale,
    setWholesalePrices: (productId, body, key) =>
      gate(() => {
        const text = JSON.stringify([productId, body]);
        const before = sentPrices.get(key);
        if (before) return before.text === text ? before.answer : env.refuse(422, 'idempotency_key_reused', 'This key was used for another request.');
        const answer = setWholesale(wholesaleList(body.wholesale_list_id), productId, body.wholesale_prices);
        sentPrices.set(key, { text, answer });
        return answer;
      }),
    // The mock has no session: it answers as to the owner, who sees the lowest price.
    checkWholesalePrices: (body) =>
      gate(() => {
        const cost = body.cost_minor ?? env.cost(body.product_id ?? '');
        // No list yet: the first price makes one, which has no set of its own.
        const own = ownSet(body.price_list_id);
        const floor = own ? floorFor(cost, undefined, body.price_list_id) : cost;
        return {
          prices: body.prices.map((p) => {
            const factor = Number(p.factor ?? '1');
            const lowest = floor === undefined ? undefined : Math.ceil(floor * factor);
            const ok = lowest === undefined ? p.price_minor > Math.round(cost * factor) : p.price_minor >= lowest;
            return { ok, rule: lowest === undefined ? 'above_cost' as const : own ? 'minimum_profit' as const : 'at_cost' as const, ...(ok || lowest === undefined ? {} : { lowest_price_minor: lowest }) };
          }),
        };
      }),
    openWholesaleList: () => gate(() => counted(wholesaleList())),
    listPriceLists: () => gate(() => lists.map(counted)),

    createPriceList: (body) =>
      gate(() => {
        if (lists.some((l) => l.name?.toLowerCase() === body.name.trim().toLowerCase())) env.refuse(409, 'duplicate_price_list', 'A price list with this name exists.');
        const made = add(body.name.trim(), body.strict === true);
        if (body.staff_may_use !== undefined) made.staff_may_use = body.staff_may_use;
        return counted(made);
      }),

    updatePriceList: (id, version, body) =>
      gate(() => {
        const l = lists.find((x) => x.id === id);
        if (!l) return env.refuse(404, 'not_found', 'That could not be found.');
        stale(l, version);
        Object.assign(l, { name: body.name?.trim() ?? l.name, strict: body.strict ?? l.strict, active: body.active ?? l.active, staff_may_use: body.staff_may_use ?? l.staff_may_use, version: (l.version ?? 1) + 1 });
        return counted(l);
      }),

    listPriceListItems: (listId, { query, productId, includeEnded }) =>
      gate(() => {
        const rows = items
          .filter((i) => i.price_list_id === listId && (!productId || i.product_id === productId) && (includeEnded || statusOf(i) !== 'ended'))
          .map(withStatus)
          .filter((i) => filterItems([i], query ?? '', (x) => [x.description ?? '', x.code ?? '']).length > 0)
          .sort((a, b) => (a.description ?? '').localeCompare(b.description ?? '') || milli(a.min_qty ?? '0') - milli(b.min_qty ?? '0'));
        return { items: rows };
      }),

    addPriceListItem: (listId, body) =>
      gate(() => {
        const list = lists.find((l) => l.id === listId);
        if (!list) return env.refuse(404, 'not_found', 'That could not be found.');
        const p = env.product(body.product_id);
        if (!p) return env.refuse(422, 'validation_failed', 'No such product.');
        const today = env.today();
        const from = body.valid_from ?? today;
        if (from < today) env.refuse(422, 'validation_failed', 'A price cannot start in the past.');
        if (body.valid_to && body.valid_to < from) env.refuse(422, 'validation_failed', 'The last day cannot be before the first day.');
        const min = three(body.min_qty);
        const same = items.filter((i) => i.price_list_id === listId && i.product_id === body.product_id && i.unit_id === body.unit_id && three(i.min_qty) === min && (!i.valid_to || (i.valid_to >= from && i.valid_to >= (i.valid_from ?? ''))) && (!body.valid_to || (i.valid_from ?? '') <= body.valid_to));
        const takeOver = same.length === 1 && !body.valid_to && (same[0]?.valid_to ?? today) <= today && (same[0]?.valid_from ?? '') <= from ? same[0] : undefined;
        if (same.length > 0 && !takeOver) env.refuse(409, 'price_item_overlap', 'This list already has a price for that item in those dates.');
        const id = env.nextId('f');
        if (takeOver) {
          // Issue #1624: the last day says which later price set it; a day the owner chose has no name.
          if (!takeOver.valid_to) takeOver.ended_by_item_id = id;
          takeOver.valid_to = dayBefore(from);
          if (takeOver.valid_from === from) for (const i of items) if (i.ended_by_item_id === takeOver.id) i.ended_by_item_id = id;
        }
        const item: PriceListItem = {
          id, price_list_id: listId, product_id: body.product_id, code: p.code, description: p.description, unit_id: body.unit_id,
          // A pack's price names the pack, as the server does (walkthrough slice 2).
          unit: body.unit_id === p.unitId ? p.unit : env.pack(body.product_id, body.unit_id)?.unit ?? p.unit,
          min_qty: min, price_minor: body.price_minor, valid_from: from, ...(body.valid_to ? { valid_to: body.valid_to } : {}), status: 'current',
        };
        items.push(item);
        return withStatus(item);
      }),

    endPriceListItem: (listId, itemId, validTo) =>
      gate(() => {
        const i = items.find((x) => x.id === itemId && x.price_list_id === listId);
        if (!i) return env.refuse(404, 'not_found', 'That could not be found.');
        if (i.valid_to) env.refuse(422, 'price_item_closed', 'This price has an end date already.');
        const never = (i.valid_from ?? '') >= env.today() && validTo === dayBefore(i.valid_from ?? '');
        if (!never && (validTo < env.today() || validTo < (i.valid_from ?? ''))) env.refuse(422, 'validation_failed', 'The last day cannot be before today or before the first day.');
        i.valid_to = validTo;
        const earlier = never && (i.valid_from ?? '') > env.today() ? items.find((x) => x.ended_by_item_id === i.id && (x.valid_to ?? '') >= (x.valid_from ?? '')) : undefined;
        if (earlier) {
          delete earlier.valid_to;
          delete earlier.ended_by_item_id;
        }
        return withStatus(i);
      }),

    listCustomerGroups: () => gate(() => groups.map(grouped)),

    createCustomerGroup: (body) =>
      gate(() => {
        if (groups.some((g) => g.name?.toLowerCase() === body.name.trim().toLowerCase())) env.refuse(409, 'duplicate_customer_group', 'A group with this name exists.');
        if (body.price_list_id && !active(body.price_list_id)) env.refuse(422, 'validation_failed', 'Choose a price list that exists and is switched on.');
        const g: CustomerGroup = { id: env.nextId('g'), name: body.name.trim(), ...(body.price_list_id ? { price_list_id: body.price_list_id } : {}), active: true, customer_count: 0, version: 1 };
        groups.push(g);
        return grouped(g);
      }),

    updateCustomerGroup: (id, version, body) =>
      gate(() => {
        const g = groups.find((x) => x.id === id);
        if (!g) return env.refuse(404, 'not_found', 'That could not be found.');
        stale(g, version);
        if (body.price_list_id && body.price_list_id !== g.price_list_id && !active(body.price_list_id)) env.refuse(422, 'validation_failed', 'Choose a price list that exists and is switched on.');
        Object.assign(g, { name: body.name.trim(), price_list_id: body.price_list_id, active: body.active, version: (g.version ?? 1) + 1 });
        return grouped(g);
      }),

    resolvePrices: (body) =>
      gate((): PriceResolution => {
        // A chosen list that is switched off or not there is refused, as the server does, never passed over.
        listChosen(body.price_list_id);
        const customer = body.customer_id ? env.customer(body.customer_id) : undefined;
        const group = groups.find((g) => g.id === customer?.customer_group_id && g.active);
        const list = active(body.price_list_id) ?? active(customer?.price_list_id) ?? active(group?.price_list_id);
        const origin = body.price_list_id && list?.id === body.price_list_id ? 'request' : list?.id === customer?.price_list_id ? 'customer' : 'customer_group';
        const date = body.sale_date ?? env.today();
        const lines = body.lines.map((l): ResolvedLine => {
          const p = env.product(l.product_id);
          if (!p) return env.refuse(422, 'validation_failed', 'No such product.');
          const unit = l.unit_id && l.unit_id !== p.unitId ? l.unit_id : undefined;
          const hit = resolveFor(body.customer_id, body.price_list_id, l.product_id, unit, l.qty, date);
          // A pack no list prices takes its own price, else the piece price times its size, as the server does (ADR-099).
          const pack = unit ? env.pack(l.product_id, unit) : undefined;
          const price = hit?.price ?? retailOf(p, pack);
          // A package whose single unit has a price is never refused: its own retail price was the lower one (issue #1621).
          const held = !hit && list && pack ? pieceRow(list, l.product_id, unit, l.qty, date) : undefined;
          const refused = !hit && list?.strict === true && !held;
          return {
            product_id: l.product_id, ...(unit ? { unit_id: unit } : {}), qty: three(l.qty), unit_price_minor: price, line_total_minor: lineTotal(price, milli(l.qty)),
            price_source: hit ? 'list' : 'retail', ...(hit ? { price_list_id: hit.list.id, break_min_qty: hit.minQty } : {}), ...(hit?.piece ? { piece_price_minor: hit.piece.minor, pieces: hit.piece.holds } : held && pack ? { piece_price_minor: held.price_minor, pieces: three(pack.factor) } : {}), ...(refused ? { problem: 'no_price_in_list' } : {}),
          };
        });
        return { ...(list ? { price_list_id: list.id, price_list: list.name, origin } : {}), lines };
      }),

    // JUSTIFICATION-A3: three new mock routes of issue #1022 (bands CRUD and the live check); none of the
    // existing pricing routes carries this state, and each is a direct mirror of its own server endpoint.
    // Issue #1022: the bands and the live check never go through the price_lists gate; they work whatever that
    // capability is, as the server's permission (retail.price.edit, retail.sale.create) does, not a capability.
    profitBands: (): Promise<ProfitBands> => env.run(() => ({ bands: [...bands], sets: [...bandSets], version: bandsVersion })),

    changeProfitBands: (version, body): Promise<ProfitBands> =>
      env.run(() => {
        if (bandsVersion !== version) env.refuse(409, 'version_conflict', 'This was changed by someone else. Reload and try again.');
        const next = body.bands ?? [];
        if (next.length > 0) {
          const seen = new Set<number>();
          let fromZero = false;
          for (const b of next) {
            if (seen.has(b.from_cost_minor)) env.refuse(422, 'profit_bands_overlap', 'Two bands start at the same cost. Each band must start at its own cost.');
            seen.add(b.from_cost_minor);
            fromZero ||= b.from_cost_minor === 0;
          }
          if (!fromZero) env.refuse(422, 'profit_bands_gap', 'The bands must cover every cost from 0 upward. Add a band that starts at 0.');
        }
        bands = [...next].sort((a, b) => a.from_cost_minor - b.from_cost_minor);
        // Issue #1064: the named sets replaced as a whole when sent (the server's checks are its own; this keeps the shape).
        if (body.sets) {
          bandSets = body.sets
            .map((s) => ({
              id: s.id ?? env.nextId('band-set'),
              name: s.name.trim(),
              bands: [...s.bands].sort((a, b) => a.from_cost_minor - b.from_cost_minor),
              category_ids: [...(s.category_ids ?? [])],
              price_list_ids: [...(s.price_list_ids ?? [])],
            }))
            .sort((a, b) => a.name.localeCompare(b.name));
        }
        bandsVersion += 1;
        return { bands: [...bands], sets: [...bandSets], version: bandsVersion };
      }),

    checkPriceFloor: (body): Promise<PriceFloorCheckResult> =>
      env.run(() => {
        const p = env.product(body.product_id);
        if (!p) return env.refuse(422, 'validation_failed', 'No such product.');
        const costPerPiece = env.cost(body.product_id);
        const pack = !body.unit_id || body.unit_id === p.unitId ? undefined : env.pack(body.product_id, body.unit_id);
        const hit = env.on() ? resolveFor(body.customer_id, body.price_list_id, body.product_id, pack ? body.unit_id : undefined, body.qty, body.sale_date ?? env.today()) : undefined;
        // Issue #1787: priced from a list with no set of its own, the price in it is the least a seller may ask.
        if (hit && !ownSet(hit.list.id)) return body.price_minor >= hit.price ? { ok: true, rule: 'list_price' } : { ok: false, rule: 'list_price', lowest_price_minor: hit.price };
        const floor = floorFor(costPerPiece, env.category?.(body.product_id), hit?.list.id);
        // Issue #1787: off a list a typed price is held to the lowest one the lists have (the mock counts every list), and never above the item's own.
        if (!hit && env.on()) {
          const unit = pack ? body.unit_id : undefined;
          const own = retailOf(p, pack);
          const found = lists.filter((l) => l.active !== false && !ownSet(l.id)).flatMap((l) => {
            const at = resolveFor(undefined, l.id, body.product_id, unit, body.qty, body.sale_date ?? env.today());
            return at ? [at.price] : [];
          });
          const least = found.length === 0 ? undefined : Math.min(own, ...found);
          const under = Math.round((floor ?? costPerPiece + 1) * Number(pack?.factor ?? '1'));
          if (least !== undefined && least >= under && body.price_minor < least) return { ok: false, rule: 'owner_price', lowest_price_minor: least };
        }
        // Issue #1064: the rule that applied. The mock has no session, so it answers as to a seller who may not see profit:
        // never the lowest price allowed (the server sends it only with retail.profit.read); a test of the owner's words
        // stubs the answer with it.
        const rule = floor !== undefined ? 'minimum_profit' as const : 'above_cost' as const;
        if (!pack) {
          return { ok: floor !== undefined ? body.price_minor >= floor : body.price_minor > costPerPiece, rule };
        }
        const baseQtyMilli = Math.round(milli(body.qty) * Number(pack.factor));
        const lineTotalMinor = lineTotal(body.price_minor, milli(body.qty));
        const lineFloor = lineTotal(floor ?? costPerPiece, baseQtyMilli);
        return { ok: floor !== undefined ? lineTotalMinor >= lineFloor : lineTotalMinor > lineFloor, rule };
      }),
  };
}

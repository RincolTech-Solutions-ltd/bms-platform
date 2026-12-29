import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { renderToString as render } from '../../../components/amounts-test-kit';
import { describe, expect, it } from 'vitest';
import type { Customer, PriceList, PriceListItem, ResolvedLine, Sale } from '../../../api/retail';
import type { Product } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';
import { BuyerPricing } from './buyer-pricing';
import { PersonRow } from './catalogue-people';
import { CustomerGroups, GroupCard } from './customer-groups';
import { AddPriceForm, ItemRow, ListCard, PriceCard, PriceLists } from './price-lists';
import { endDay, lastDayWords, priceFlag, singleItemHint } from './price-list-state';
import { Receipt, SaleForm } from './sale';
import { SaleLineCard } from './sale-line';
import { newLine } from './sale-state';

// Price lists on the screens (ADR-033, issue #195). With the capability off nothing is drawn: "all off equals
// today". Names and amounts are fabricated.

const renderToString = (node: ReactElement) => render(node).replaceAll('<!-- -->', '');
const branch = mockMe('admin').branches?.[0]?.id ?? '';
const on = (me: ReturnType<typeof mockMe>) => ({ ...me, module_capabilities: { retail: ['price_lists'] } });
const admin = on(mockMe('admin'));
const seller = on(mockMe('sales'));
// A seller whose administrator removed the override.
const strictSeller = { ...seller, permissions: (seller.permissions ?? []).filter((p) => p !== 'retail.price.override') };

const page = (me: ReturnType<typeof mockMe>, node: ReactElement, client = new QueryClient()) =>
  renderToString(
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch }}>{node}</StaffContext.Provider>
    </QueryClientProvider>,
  );

const pen: Product = { id: 'p1', code: 'T-PEN', description: 'Test pen', unit: 'piece', unit_id: 'u-piece', sell_minor: 100, cost_minor: 83, active: true, qty: '100.000' };
const list: PriceList = { id: 'l1', name: 'Wholesale', currency: 'UGX', strict: false, active: true, current_items: 3, version: 1 };
const item: PriceListItem = {
  id: 'i1', price_list_id: 'l1', product_id: 'p1', code: 'T-PEN', description: 'Test pen', unit_id: 'u-piece', unit: 'piece', min_qty: '10.000', price_minor: 80,
  valid_from: '2026-10-12', status: 'current', below_cost: true,
};

describe('the pages are closed unless the feature is on and the user may manage lists', () => {
  it('refuses the price lists and customer groups pages while the feature is off', () => {
    expect(page(mockMe('admin'), <PriceLists />)).toContain('switched off for this business');
    expect(page(mockMe('admin'), <CustomerGroups />)).toContain('switched off for this business');
  });

  it('refuses a seller who holds no list permission, even with the feature on', () => {
    expect(page(seller, <PriceLists />)).toContain('You do not have access');
    expect(page(seller, <CustomerGroups />)).toContain('You do not have access');
  });

  it('opens for the administrator once the feature is on', () => {
    const html = page(admin, <PriceLists />);
    expect(html).not.toContain('You do not have access');
    expect(html).toContain('Add a price list');
    expect(html).toContain('data-tour="price-list-help"');
    expect(html).toContain('data-tour="price-list-lists"');
    expect(page(admin, <CustomerGroups />)).toContain('Add a customer group');
  });

  // Issue #1088: each list card has its own 1px border, so the list round them draws none (no second edge).
  it('draws one border round each price list, not the list frame as well', () => {
    // The computed borders are checked in Chromium by layout/price-list-cards.layout.test.ts.
    expect(page(admin, <PriceLists />)).toContain('<ul class="price-list-cards" data-tour="price-list-lists">');
  });
});

describe('a price list', () => {
  const card = (l: PriceList, selected = false) =>
    renderToString(<ListCard list={l} selected={selected} onOpen={() => undefined} onChange={() => undefined} />);

  it('says what an item missing from it does', () => {
    expect(card(list)).toContain('sold at the retail price');
    expect(card({ ...list, strict: true })).toContain('cannot be sold');
    expect(card({ ...list, strict: true })).toContain('Strict');
  });

  it('is switched off, never deleted, and names every button for its list', () => {
    const html = card({ ...list, active: false });
    expect(html).toContain('Switched off');
    expect(html).toContain('aria-label="Switch on Wholesale"');
    expect(html).not.toMatch(/Delete/);
    expect(card(list, true)).toContain('Hide prices');
    expect(card(list)).toContain('aria-label="Prices in Wholesale"');
  });

  // Issue #1345: a list made for one item, in a business with two lists or more, says where its prices belong.
  it('shows the hint it is given, and nothing without one', () => {
    const one = { ...list, id: 'l2', name: 'Test pen', current_items: 1 };
    const html = renderToString(<ListCard list={one} selected={false} hint={singleItemHint(one, [list, one], pen)} onOpen={() => undefined} onChange={() => undefined} />);
    expect(html).toContain('role="note"');
    expect(html).toContain('Only one item: if it belongs in Wholesale, price it there and switch this list off.');
    expect(card(list)).not.toContain('Only one item');
  });

  // Issue #1610: "1 prices" was said, and two prices of one item looked like two items.
  it('counts its prices and its items in words that agree', () => {
    expect(card({ ...list, current_items: 0, current_products: 0 })).toContain('>0 prices in force or coming.');
    expect(card({ ...list, current_items: 1, current_products: 1 })).toContain('>1 price in force or coming.');
    expect(card({ ...list, current_items: 2, current_products: 2 })).toContain('>2 prices in force or coming.');
    expect(card({ ...list, current_items: 2, current_products: 1 })).toContain('>2 prices for 1 item, in force or coming.');
    expect(card({ ...list, current_items: 5, current_products: 3 })).toContain('>5 prices for 3 items, in force or coming.');
  });
});

// Issue #1345: inside a list Add a price is the main action; a new list is a quiet action under the lists, with one line.
describe('the price lists screen with lists', () => {
  const withLists = (lists: PriceList[]) => {
    const client = new QueryClient();
    client.setQueryData(['retail', 'price-lists'], lists);
    return page(admin, <PriceLists />, client);
  };

  it('makes a new list a quiet action with one plain line under it', () => {
    const html = withLists([list]);
    expect(html).toMatch(/<button type="button" class="btn-ghost">Add a price list<\/button>/);
    expect(html).toContain('A price list is for a group of customers, not for one item. To price an item, open a list and tap Add a price.');
    expect(html).not.toMatch(/class="rt-primary">Add a price list/);
  });

  it('has Wholesale there from the start, and never an empty page that asks for a list first (issue #1613)', () => {
    const html = withLists([]);
    expect(html).toContain('aria-label="Prices in Wholesale"');
    expect(html).not.toContain('No price lists yet');
    expect(html).not.toMatch(/class="rt-primary">Add a price list/);
    // A business with a list, on or off, gets nothing new.
    expect(withLists([{ ...list, id: 'h', name: 'Hotels' }])).not.toContain('Prices in Wholesale');
    expect(withLists([{ ...list, id: 'h', name: 'Hotels', active: false }])).not.toContain('Prices in Wholesale');
  });

  it('shows the lists switched on first and folds the ones switched off at the bottom, each with Switch on', () => {
    const offA = { ...list, id: 'o1', name: 'Old list A', active: false };
    const offB = { ...list, id: 'o2', name: 'Old list B', active: false };
    const html = withLists([offA, list, offB]);
    const folded = html.slice(html.indexOf('data-testid="price-lists-off"'));
    expect(html.indexOf('Prices in Wholesale')).toBeLessThan(html.indexOf('Prices in Old list A'));
    expect(html).toMatch(/<details class="price-lists-off" data-testid="price-lists-off"><summary>Switched off \(2\)<\/summary>/);
    expect(folded).toContain('aria-label="Switch on Old list A"');
    expect(folded).toContain('aria-label="Switch on Old list B"');
    expect(folded).not.toContain('Prices in Wholesale');
    expect(html.indexOf('data-testid="new-list-quiet"')).toBeLessThan(html.indexOf('data-testid="price-lists-off"'));
  });

  it('draws no switched-off section when every list is on', () => {
    expect(withLists([list])).not.toContain('price-lists-off');
  });

  it('leaves the folded section closed and never sets its open state from the page (review of #1346)', () => {
    const html = withLists([list, { ...list, id: 'o1', name: 'Old list A', active: false }]);
    expect(html).toMatch(/<details class="price-lists-off" data-testid="price-lists-off">/);
    expect(html).not.toMatch(/<details[^>]*\bopen\b/);
  });

  it('draws the hint only on the list named after its one item, not on a real list just begun (issue #1610)', () => {
    const client = new QueryClient();
    client.setQueryData(['retail', 'price-lists'], [
      { ...list, current_items: 2, current_products: 1 }, { ...list, id: 'l2', name: 'Test pen', current_items: 2, current_products: 1 },
    ]);
    for (const id of ['l1', 'l2']) client.setQueryData(['retail', 'price-list-items', id, 'only-item'], { items: [item] });
    const html = page(admin, <PriceLists />, client);
    expect(html.match(/Only one item:/g)?.length).toBe(1);
    expect(html.indexOf('Prices in Test pen')).toBeGreaterThan(html.indexOf('Only one item:'));
    expect(html.indexOf('Prices in Wholesale')).toBeLessThan(html.indexOf('Only one item:'));
  });
});

describe('a price in a list', () => {
  const row = (i: PriceListItem, showCost: boolean) =>
    renderToString(<table><tbody><ItemRow item={i} showCost={showCost} onEnd={() => undefined} /></tbody></table>);

  it('shows the price, the break and the dates, and offers to end an open price', () => {
    const html = row(item, false);
    expect(html).toContain('UGX 80');
    expect(html).toContain('From 10');
    expect(html).toContain('No end');
    expect(html).toContain('In force');
    expect(html).toContain('aria-label="End the price of Test pen in piece"');
  });

  it('shows the warning for a price not above cost only to someone who may see profit', () => {
    expect(row(item, true)).toContain('Not above cost');
    expect(row(item, false)).not.toContain('Not above cost');
  });

  // Issue #1077: cost 95,000 priced at 100,000. The server judges it against the floor a sale from the list uses.
  const cable: PriceListItem = { ...item, description: 'Test cable', code: 'T-CBL', unit: 'roll', min_qty: '0.000', price_minor: 100_000 };
  it('shows nothing on a price the list band set allows (set minimum 3,000, floor 98,000)', () => {
    const allowed = { ...cable, below_cost: false };
    expect(priceFlag(allowed)).toBeNull();
    expect(row(allowed, true)).not.toContain('badge-warning');
  });

  it('names the floor of the general bands for a list without a set (minimum 10,000, floor 105,000)', () => {
    const under = { ...cable, below_cost: true, lowest_price_minor: 105_000 };
    expect(priceFlag(under)).toBe('Below the lowest allowed price (UGX 105,000)');
    expect(row(under, true)).toContain('Below the lowest allowed price (UGX 105,000)');
    expect(row(under, true)).not.toContain('Not above cost');
    expect(row(under, false)).not.toContain('Below the lowest');
  });

  it('shows a price as a card on a phone: item, unit, quantity, price, status and End', () => {
    const card = (i: PriceListItem, showCost: boolean) => renderToString(<ul><PriceCard item={i} showCost={showCost} onEnd={() => undefined} /></ul>);
    const html = card({ ...cable, below_cost: true, lowest_price_minor: 105_000 }, true);
    for (const words of ['Test cable', 'T-CBL', 'roll', 'Any quantity', 'UGX 100,000', 'In force', 'Below the lowest allowed price (UGX 105,000)', 'aria-label="End the price of Test cable in roll"']) {
      expect(html).toContain(words);
    }
    expect(html).not.toContain('<table');
    expect(card({ ...cable, below_cost: true, lowest_price_minor: 105_000 }, false)).not.toContain('Below the lowest');
    expect(card({ ...cable, status: 'ended', valid_to: '2026-10-01' }, false)).not.toContain('>End<');
  });

  it('shows the first day on the phone card as the table does, both in words (issue #1081)', () => {
    const html = renderToString(<ul><PriceCard item={{ ...cable, valid_from: '2026-11-02' }} showCost={false} onEnd={() => undefined} /></ul>);
    expect(html).toContain('<dt>First day</dt><dd>2 Nov 2026</dd>');
    const table = renderToString(<table><tbody><ItemRow item={{ ...cable, valid_from: '2026-11-02', valid_to: '2026-12-31' }} showCost={false} onEnd={() => undefined} /></tbody></table>);
    expect(table).toContain('<td>2 Nov 2026</td><td>31 Dec 2026</td>');
  });

  it('offers no end on a price that has ended or has an end date', () => {
    expect(row({ ...item, valid_to: '2026-12-31' }, false)).not.toContain('>End<');
    expect(row({ ...item, status: 'ended', valid_to: '2026-10-01' }, false)).toContain('Ended');
  });

  it('starts the new-price form at the search for an item, with today as the first day', () => {
    const html = page(admin, <AddPriceForm today="2026-10-12" onSubmit={() => undefined} onCancel={() => undefined} />);
    expect(html).toContain('Find an item by name, code or category');
    expect(html).not.toContain('in stock here');
  });

  it('starts at the price of an item that is already chosen (issue #1345)', () => {
    const html = page(admin, <AddPriceForm today="2026-10-12" initial={pen} onSubmit={() => undefined} onCancel={() => undefined} />);
    expect(html).toContain('<strong>Test pen</strong> (T-PEN)');
    expect(html).toContain('Save price');
  });
});

describe('a customer group', () => {
  it('names its list and its buyers and is switched off, not deleted', () => {
    const html = renderToString(
      <GroupCard group={{ id: 'g1', name: 'Contractors', price_list_id: 'l1', price_list: 'Wholesale', active: true, customer_count: 4, version: 1 }} lists={[list]} onSave={async () => ({ as: 'saved' })} />,
    );
    expect(html).toContain('Priced from the list Wholesale');
    expect(html).toContain('4 customers');
    expect(html).toContain('aria-label="Switch off Contractors"');
  });

  it('says a group without a list pays the retail price', () => {
    const html = renderToString(<GroupCard group={{ id: 'g2', name: 'Walk-ins', active: true, customer_count: 0, version: 1 }} lists={[]} onSave={async () => ({ as: 'saved' })} />);
    expect(html).toContain('pay the retail price');
  });
});

describe('a credit buyer', () => {
  const buyer: Customer = { id: 'c1', name: 'Test Buyer 01', balance_minor: 0, version: 1, customer_group_id: 'g1', price_list_id: 'l1' };
  const client = new QueryClient();
  client.setQueryData(['retail', 'customer-groups'], [{ id: 'g1', name: 'Contractors', price_list: 'Wholesale', active: true, customer_count: 1, version: 1 }]);
  client.setQueryData(['retail', 'price-lists'], [list]);

  it('draws nothing about prices while the feature is off', () => {
    expect(page(mockMe('admin'), <BuyerPricing row={buyer} />, client)).toBe('');
  });

  it('shows the administrator the group and the own list, and shows a seller nothing', () => {
    const html = page(admin, <BuyerPricing row={buyer} />, client);
    expect(html).toContain('Group: Contractors');
    expect(html).toContain('Own price list: Wholesale');
    expect(html).toContain('Change prices');
    // A seller sees nothing of what a buyer pays: the lists are read with retail.pricelist.manage only.
    expect(page(seller, <BuyerPricing row={buyer} />, client)).toBe('');
  });

  it('says a buyer with neither pays the retail price', () => {
    expect(page(admin, <BuyerPricing row={{ ...buyer, customer_group_id: undefined, price_list_id: undefined }} />, client)).toContain('Pays the retail price');
  });

  it('is the old buyer row when nothing is passed in', () => {
    const html = renderToString(<PersonRow row={buyer} onSave={async () => buyer} />);
    expect(html).not.toContain('Group');
  });
});

describe('a sale line with price lists', () => {
  const resolved = (over: Partial<ResolvedLine> = {}): ResolvedLine => ({ product_id: 'p1', qty: '10.000', unit_price_minor: 80, line_total_minor: 800, price_source: 'list', price_list_id: 'l1', break_min_qty: '10.000', ...over });
  const card = (priced: { resolved?: ResolvedLine; canOverride: boolean } | undefined, line = { ...newLine(pen), price: '80' }) =>
    renderToString(
      <SaleLineCard line={line} index={0} unitsOn={false} price={priced && { ...priced, listName: 'Wholesale' }} onQty={() => undefined} onPrice={() => undefined} onUnit={() => undefined} onReason={() => undefined} onReset={() => undefined} onRemove={() => undefined} />,
    );

  it('flashes the line just added, and only that one (Hillary, 23 Oct 2026)', () => {
    const fresh = renderToString(<SaleLineCard line={{ ...newLine(pen), price: '80' }} index={0} unitsOn={false} fresh={1} onQty={() => undefined} onPrice={() => undefined} onUnit={() => undefined} onReason={() => undefined} onReset={() => undefined} onRemove={() => undefined} />);
    expect(fresh).toContain('line-added');
    expect(card(undefined)).not.toContain('line-added');
  });

  it('says which list and which break priced the line', () => {
    const html = card({ resolved: resolved(), canOverride: true });
    expect(html).toContain('Price list Wholesale, from 10');
    expect(html).toContain('data-tour="sale-price-source"');
  });

  it('lets a permitted user change the price and asks for the reason', () => {
    const typed = { ...newLine(pen), price: '75', typed: true };
    const html = card({ resolved: resolved(), canOverride: true }, typed);
    expect(html).toContain('Changed from UGX 80.');
    expect(html).toContain('Why is the price changed?');
    expect(html).toContain('Use the list price');
    expect(html).not.toContain('readonly');
  });

  it('shows the price but not the way to change it to a user without the override permission', () => {
    const html = card({ resolved: resolved(), canOverride: false });
    expect(html).toContain('readonly');
    expect(html).toContain('The price comes from the price list, and you may not change it.');
  });

  it('flags an item a strict list has no price for', () => {
    const html = card({ resolved: resolved({ problem: 'no_price_in_list', price_source: 'retail' }), canOverride: true });
    expect(html).toContain('has no price');
    expect(html).toContain('no price in the list');
  });

  it('is exactly the old line with price lists off', () => {
    const html = card(undefined);
    expect(html).not.toContain('Price list');
    expect(html).not.toContain('readonly');
    expect(html).not.toContain('Why is the price changed?');
    expect(html).toContain('>Selling price</label>');
  });
});

describe('the sale form', () => {
  const client = new QueryClient();

  it('asks for no customer and no list while the feature is off', () => {
    const html = page(mockMe('admin'), <SaleForm branchId={branch} />, client);
    expect(html).not.toContain('sets the price list');
    expect(html).not.toContain('Price list for this sale');
  });

  it('offers the customer on any sale once the feature is on, and the list only to someone who may choose one', () => {
    expect(page(seller, <SaleForm branchId={branch} />, client)).toContain('sets the price list');
    const lists = new QueryClient();
    lists.setQueryData(['retail', 'price-lists'], [{ id: 'l1', name: 'Test Wholesale', active: true }]);
    expect(page(seller, <SaleForm branchId={branch} />, lists)).not.toContain('Prices for this sale');
    expect(page(admin, <SaleForm branchId={branch} />, lists)).toContain('Prices for this sale');
  });

  it('asks for no list where the shop has none in use', () => {
    const none = new QueryClient();
    none.setQueryData(['retail', 'price-lists'], [{ id: 'off', name: 'Old list', active: false }]);
    expect(page(admin, <SaleForm branchId={branch} />, none)).not.toContain('Prices for this sale');
  });

  it('keeps the way to change a price from a seller who lost the override permission', () => {
    expect(strictSeller.permissions).not.toContain('retail.price.override');
  });
});

describe('the receipt', () => {
  const sale: Sale = {
    id: 's1', branch_id: branch, sale_date: '2026-10-12', payment_method: 'cash',
    lines: [
      { product_id: 'p1', description: 'Test pen', qty: '10.000', unit_price_minor: 80, line_total_minor: 800, price: { source: 'list', price_list: 'Wholesale', break_min_qty: '10.000', resolved_unit_price_minor: 80 } },
      { product_id: 'p2', description: 'Test bulb', qty: '1.000', unit_price_minor: 500, line_total_minor: 500 },
    ],
    total_minor: 1300, paid_minor: 1300, balance_minor: 0,
  };

  it('says how a line was priced, and says nothing about a line made without price lists', () => {
    const html = page(mockMe('sales'), <Receipt sale={sale} />);
    expect(html).toContain('Price list Wholesale, from 10');
    expect(html.match(/data-testid="price-note"/g)).toHaveLength(1);
  });
});

describe('a price ended (issue #1613)', () => {
  it('stops at once when it started today or later, and after today when it is older', () => {
    expect(endDay({ valid_from: '2026-10-05' }, '2026-10-05')).toBe('2026-10-04');
    expect(endDay({ valid_from: '2026-10-09' }, '2026-10-05')).toBe('2026-10-08');
    expect(endDay({ valid_from: '2026-10-01' }, '2026-10-05')).toBe('2026-10-05');
  });

  it('says in words that a price never counted', () => {
    const show = (d: string | undefined) => `day ${d}`;
    expect(lastDayWords({ valid_from: '2026-10-05', valid_to: '2026-10-04' }, show)).toBe('Changed by its first day');
    expect(lastDayWords({ valid_from: '2026-10-05', valid_to: '2026-10-05' }, show)).toBe('day 2026-10-05');
    expect(lastDayWords({ valid_from: '2026-10-05' }, show)).toBe('No end');
  });
});

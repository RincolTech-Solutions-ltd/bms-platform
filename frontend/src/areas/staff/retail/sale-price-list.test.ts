import { describe, expect, it } from 'vitest';
import type { Customer, CustomerGroup, PriceList, Product } from '../../../api/retail';
import { normalPriceNote } from './price-state';
import { normalName, ownListOf } from './sale-price-list';
import { newLine } from './sale-state';
import { otherUnitsOf } from './unit-prices';

// The list of a sale and the price of each unit (issue #1502). Every name and figure is invented.

const lists = [{ id: 'w', name: 'Wholesale', active: true }, { id: 'h', name: 'Hotels', active: true }] as PriceList[];
const groups = [{ id: 'g', name: 'Test group', price_list_id: 'w', active: true }] as CustomerGroup[];
const buyer = (c: Partial<Customer>) => ({ id: 'c', name: 'Test Buyer 01', ...c }) as Customer;

describe('the list a customer brings', () => {
  it('is their own first, then the one of their group', () => {
    expect(ownListOf(buyer({ price_list_id: 'h', customer_group_id: 'g' }), groups, lists)).toEqual({ id: 'h', from: 'customer' });
    expect(ownListOf(buyer({ customer_group_id: 'g' }), groups, lists)).toEqual({ id: 'w', from: 'group' });
  });

  it('is none without a customer, without a list, and when the list is switched off', () => {
    expect(ownListOf(undefined, groups, lists)).toBeNull();
    expect(ownListOf(buyer({}), groups, lists)).toBeNull();
    expect(ownListOf(buyer({ price_list_id: 'off' }), groups, lists)).toBeNull();
  });
});

it("calls the item's own price Retail, unless a list of the shop has that name", () => {
  expect(normalName(lists)).toBe('Retail');
  expect(normalName([...lists, { id: 'r', name: 'Retail', active: true } as PriceList])).toBe('Normal price');
});

describe('a unit the chosen list has no price for', () => {
  const retail = { product_id: 'p', price_source: 'retail', unit_price_minor: 1000 } as const;

  it('is said on the item, with the list and the unit', () => {
    expect(normalPriceNote(retail, 'Wholesale', 'Carton')).toBe('Wholesale has no price for the carton. The normal price is used.');
  });

  it('is not said when the list has a price, or when no list is used', () => {
    expect(normalPriceNote({ ...retail, price_source: 'list' }, 'Wholesale', 'Carton')).toBeNull();
    expect(normalPriceNote(retail, undefined, 'Carton')).toBeNull();
  });
});

describe('the units not chosen', () => {
  const soda = { id: 'p1', description: 'Test soda', unit: 'piece', sell_minor: 1000, packs: [{ unit_id: 'u', unit: 'carton', factor: '24.000', active: true, sell_minor: 22000 }] } as unknown as Product;
  const plain = { id: 'p2', description: 'Test soap', unit: 'piece', sell_minor: 500 } as unknown as Product;
  const draft = { branchId: 'b', customerId: 'c', priceListId: 'w', lines: [newLine(plain), { ...newLine(soda), qty: '3' }] };

  it('are asked of the server at the same quantity, for the same customer and list', () => {
    const asked = otherUnitsOf(draft);
    expect(asked?.keys).toEqual(['1:u']);
    expect(asked?.request).toMatchObject({ branch_id: 'b', customer_id: 'c', price_list_id: 'w' });
    expect(asked?.request.lines).toHaveLength(1);
    expect(asked?.request.lines?.[0]).toMatchObject({ product_id: 'p1' });
  });

  it('ask nothing when no item has another unit', () => {
    expect(otherUnitsOf({ ...draft, lines: [newLine(plain)] })).toBeNull();
  });
});

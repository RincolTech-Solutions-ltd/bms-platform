// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState, type ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Customer, Pack, PriceList, Product, ResolvedLine } from '../../../api/retail';

// Prices for this sale and the unit choice of an item, as a seller uses them (issue #1502). Every name and figure is invented.

let lists: PriceList[] = [];
const groups = vi.fn(() => Promise.resolve([{ id: 'g', name: 'Test group', price_list_id: 'w', active: true }]));
vi.mock('../../../api/retail', async (original) => ({
  ...(await original<typeof import('../../../api/retail')>()),
  retail: {
    listPriceLists: () => Promise.resolve(lists),
    listCustomerGroups: () => groups(),
  },
}));
const { PriceListChoice } = await import('./sale-price-list');
const { SaleLineCard } = await import('./sale-line');
const { newLine } = await import('./sale-state');

const list = (id: string, name: string) => ({ id, name, active: true }) as PriceList;
const grouped = { id: 'c', name: 'Test Buyer 01', customer_group_id: 'g' } as Customer;

function Sale({ chose = () => undefined }: { chose?: (id: string | undefined) => void }) {
  const [value, setValue] = useState<string>();
  const [buyer, setBuyer] = useState<Customer>();
  return (
    <>
      <button type="button" onClick={() => setBuyer(grouped)}>Choose the buyer</button>
      <PriceListChoice value={value} onChange={(id) => { setValue(id); chose(id); }} customer={buyer} answer={undefined} />
    </>
  );
}

const show = (node: ReactElement) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);
const chosen = () => screen.getAllByRole('radio').filter((r) => r.getAttribute('aria-checked') === 'true').map((r) => r.textContent);

afterEach(cleanup);

describe('Prices for this sale', () => {
  it('shows the list of the customer as chosen, and asks the server for nothing the seller did not choose', async () => {
    lists = [list('w', 'Wholesale')];
    const chose = vi.fn();
    show(<Sale chose={chose} />);
    await screen.findByRole('radiogroup', { name: 'Prices for this sale' });
    expect(chosen()).toEqual(['Retail']);
    fireEvent.click(screen.getByRole('button', { name: 'Choose the buyer' }));
    expect(await screen.findByText("Wholesale is the list of this customer's group, so Retail is not offered.")).toBeTruthy();
    expect(chosen()).toEqual(['Wholesale']);
    expect((screen.getByRole('radio', { name: 'Retail' }) as HTMLButtonElement).disabled).toBe(true);
    expect(chose).not.toHaveBeenCalled();
  });

  it('asks for no customer groups for a seller, who may not read them (issue #1808)', async () => {
    lists = [{ ...list('w', 'Wholesale'), staff_may_use: true } as PriceList];
    groups.mockClear();
    show(<PriceListChoice value={undefined} onChange={() => undefined} customer={grouped} answer={undefined} staff />);
    await screen.findByRole('radio', { name: 'Wholesale' });
    expect(groups).not.toHaveBeenCalled();
  });

  it('keeps a list the seller chose when a customer with another list is chosen after it', async () => {
    lists = [list('w', 'Wholesale'), list('h', 'Hotels')];
    show(<Sale />);
    fireEvent.click(await screen.findByRole('radio', { name: 'Hotels' }));
    fireEvent.click(screen.getByRole('button', { name: 'Choose the buyer' }));
    await new Promise((r) => setTimeout(r, 20));
    expect(chosen()).toEqual(['Hotels']);
  });

  it('opens a sheet with more than three choices', async () => {
    lists = [list('w', 'Wholesale'), list('h', 'Hotels'), list('s', 'Schools')];
    show(<Sale />);
    fireEvent.click(await screen.findByRole('button', { name: 'Prices for this sale: Retail' }));
    fireEvent.click(screen.getByText('Schools'));
    expect(screen.getByRole('button', { name: 'Prices for this sale: Schools' })).toBeTruthy();
  });
});

describe('an item sold in two units', () => {
  const carton = { id: 'k', product_id: 'p1', unit_id: 'u', unit: 'carton', factor: '24.000', active: true, sell_minor: 22_000 } as Pack;
  const soda = { id: 'p1', description: 'Test soda', unit: 'piece', sell_minor: 1_000, qty: '48.000', packs: [carton] } as Product;
  const resolved = { product_id: 'p1', price_source: 'retail', unit_price_minor: 1_000 } as ResolvedLine;

  it('shows the price of each unit as the server gave it, chooses one in a tap, and says when the list has no price', () => {
    const onUnit = vi.fn();
    show(<SaleLineCard line={newLine(soda)} index={0} unitsOn warnStock unitPrice={() => 21_500} price={{ resolved, listName: 'Wholesale', canOverride: true }}
      onQty={() => undefined} onPrice={() => undefined} onUnit={onUnit} onReason={() => undefined} onReset={() => undefined} onRemove={() => undefined} />);
    expect(screen.getByText('Wholesale has no price for the piece. The normal price is used.')).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'By the piece UGX 1,000' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('radio', { name: 'By the carton (24 pieces) UGX 21,500' }));
    expect(onUnit).toHaveBeenCalledWith('u');
  });

  it('says how the price of a package that follows the single unit is made, until the seller changes it (issue #1621)', () => {
    const line = { ...newLine(soda), unitId: 'u' };
    const follows = { product_id: 'p1', price_source: 'list', break_min_qty: '0.000', unit_price_minor: 21_600, piece_price_minor: 900, pieces: '24.000' } as ResolvedLine;
    const card = (shown: typeof line) => <SaleLineCard line={shown} index={0} unitsOn price={{ resolved: follows, listName: 'Wholesale', canOverride: true }}
      onQty={() => undefined} onPrice={() => undefined} onUnit={() => undefined} onReason={() => undefined} onReset={() => undefined} onRemove={() => undefined} />;
    show(card(line));
    expect(screen.getByTestId('price-from-0').textContent).toBe('Wholesale: 24 x UGX 900');
    cleanup();
    show(card({ ...line, price: '20000', typed: true }));
    expect(screen.queryByTestId('price-from-0')).toBeNull();
  });

  it('opens the price from the amount, and has it open by itself when it is below the floor', () => {
    const card = (below: boolean) => <SaleLineCard line={newLine(soda)} index={0} unitsOn price={{ resolved, canOverride: true }} floorBelow={below} floorWords="Test floor words"
      onQty={() => undefined} onPrice={() => undefined} onUnit={() => undefined} onRemove={() => undefined} />;
    show(card(false));
    expect(screen.queryByRole('textbox', { name: 'Selling price' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /edit price$/ }));
    expect(screen.getByRole('textbox', { name: 'Selling price' })).toBeTruthy();
    cleanup();
    show(card(true));
    expect(screen.getByRole('textbox', { name: 'Selling price' })).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe('Test floor words');
  });
});

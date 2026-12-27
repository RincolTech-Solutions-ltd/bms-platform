// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { retail, type Customer, type PriceList, type PriceResolution, type Product, type ResolveRequest } from '../../../api/retail';
import { createMockRetail, mockMe } from '../../../api/retail-mock';
import { OfflineProvider } from '../../../offline/offline-context';
import { testOffline } from '../../../offline/test-kit';
import { PICKER_LABEL } from '../../../test-utils/item-picker';
import { StaffContext } from '../context';
import { saveDraft } from './idempotency';
import { SaleForm } from './sale';
import type { Draft } from './sale-state';

// The search and the pictures on Sell show the price that goes on the sale (issue #1610): with Wholesale chosen they said the retail
// price, and the sale then took the wholesale one. The phone searches the copy it keeps, online and offline. Every name and figure is invented.

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
});

const BRANCH = '00000000-0000-4000-8000-0000000000a1';
const me = { ...mockMe('admin'), module_capabilities: { retail: ['units', 'price_lists'] } };
const item = (id: string, description: string, sell_minor: number, more: object = {}) => ({ id, code: `T-${id}`, description, unit: 'metre', sell_minor, qty: '480.000', active: true, ...more }) as unknown as Product;
const CABLE = item('p1', 'Test cable', 1_000, { packs: [{ unit_id: 'u', unit: 'roll', factor: '100.000', active: true, sell_minor: 90_000 }] });
const TAPE = item('p2', 'Test tape', 500);
const WHOLESALE = { id: 'w', name: 'Wholesale', active: true } as PriceList;
const BUYER = { id: 'a', name: 'Test Buyer 01', price_list_id: 'w' } as Customer;

/** Wholesale has a price for the cable only: 800 a metre. */
const answer = (r: ResolveRequest, tape: object = {}): PriceResolution => ({
  price_list_id: 'w', price_list: 'Wholesale', origin: 'request',
  lines: r.lines.map((l) => ({ product_id: l.product_id, qty: l.qty, ...(l.product_id === 'p1' ? { price_source: 'list', unit_price_minor: l.unit_id ? 70_000 : 800 } : { price_source: 'retail', unit_price_minor: 500, ...tape }) })),
}) as PriceResolution;

const phone = (on: boolean) => vi.stubGlobal('matchMedia', (query: string) => ({ matches: on && query.includes('max-width'), media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));

beforeEach(() => {
  phone(true);
  Object.assign(retail, createMockRetail());
  vi.spyOn(retail, 'listPriceLists').mockResolvedValue([WHOLESALE]);
  vi.spyOn(retail, 'listCustomers').mockResolvedValue([BUYER]);
  vi.spyOn(retail, 'listProducts').mockResolvedValue([CABLE, TAPE]);
  vi.spyOn(retail, 'resolvePrices').mockImplementation((r) => Promise.resolve(answer(r)));
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function sell(kept: Partial<Draft> = {}, { online = true, pictures = false } = {}) {
  const draft: Draft = { branchId: BRANCH, method: 'cash', customerId: '', newBuyerName: '', newBuyerContact: '', dueDate: '', lines: [], ...kept };
  saveDraft(sessionStorage, `sale:${me.user_id}:${BRANCH}`, { key: 'k1', draft });
  const offline = testOffline(me, { online, catalogue: { pricesAsOf: new Date().toISOString(), products: { [BRANCH]: [CABLE, TAPE] }, customers: [] } });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch: BRANCH }}>
        <OfflineProvider value={offline}><SaleForm branchId={BRANCH} pickView={pictures ? 'pictures' : 'search'} /></OfflineProvider>
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
}
const openSearch = () => fireEvent.click(document.getElementById('sale-search-open') as HTMLElement);
const option = (name: string) => screen.findByRole('option', { name: new RegExp(`^${name}`) });
const says = async (name: string, words: string) => {
  const row = await option(name);
  await waitFor(() => expect(row.textContent).toContain(words));
  return row.textContent ?? '';
};

describe('the item search on Sell', () => {
  it('shows the price of the list chosen, from the copy on the phone, and that price goes on the sale', async () => {
    sell({ priceListId: 'w' });
    openSearch();
    expect(await says('Test cable', 'UGX 800')).not.toContain('1,000');
    fireEvent.click(await option('Test cable'));
    await waitFor(() => expect(document.querySelector('.line-card')?.textContent).toContain('UGX 800'));
    expect(document.querySelector('.line-card')?.textContent).not.toContain('UGX 1,000');
  });

  it('says so where the list has no price and the normal price is the one taken', async () => {
    sell({ priceListId: 'w' });
    openSearch();
    await says('Test tape', 'UGX 500 (normal price)');
    expect(await says('Test cable', 'UGX 800')).not.toContain('normal price');
  });

  it('says there is no price where a strict list would refuse the item', async () => {
    vi.mocked(retail.resolvePrices).mockImplementation((r) => Promise.resolve(answer(r, { problem: 'no_price_in_list' })));
    sell({ priceListId: 'w' });
    openSearch();
    expect(await says('Test tape', 'No price in the list')).not.toContain('UGX');
  });

  it('never shows the retail price while the list is asked, nor when nobody answers', async () => {
    let fail: (e: Error) => void = () => undefined;
    vi.mocked(retail.resolvePrices).mockImplementation(() => new Promise((_, no) => { fail = no; }));
    sell({ priceListId: 'w' });
    openSearch();
    expect(await says('Test cable', '...')).not.toContain('UGX');
    await waitFor(() => expect(retail.resolvePrices).toHaveBeenCalled());
    act(() => fail(new TypeError('Failed to fetch')));
    expect(await says('Test cable', 'Price not known')).not.toContain('UGX');
  });

  it('follows the list of the customer on the sale', async () => {
    sell({ customerId: 'a' });
    openSearch();
    await says('Test cable', 'UGX 800');
    expect(vi.mocked(retail.resolvePrices).mock.calls[0]?.[0]).toMatchObject({ branch_id: BRANCH, customer_id: 'a' });
  });

  it('asks once for the items drawn, each for one of its own unit, and for nothing at Retail', async () => {
    sell({ priceListId: 'w' });
    openSearch();
    await says('Test cable', 'UGX 800');
    expect(vi.mocked(retail.resolvePrices).mock.calls.map(([r]) => r)).toEqual([
      { branch_id: BRANCH, price_list_id: 'w', lines: [{ product_id: 'p1', qty: '1.000' }, { product_id: 'p2', qty: '1.000' }] },
    ]);
    cleanup();
    vi.mocked(retail.resolvePrices).mockClear();
    sell();
    openSearch();
    await says('Test cable', 'UGX 1,000');
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    expect(retail.resolvePrices).not.toHaveBeenCalled();
  });

  it('shows it on a laptop too', async () => {
    phone(false);
    sell({ priceListId: 'w' });
    fireEvent.change(screen.getByRole('combobox', { name: PICKER_LABEL }), { target: { value: 'test' } });
    await says('Test cable', 'UGX 800 each');
    await says('Test tape', 'UGX 500 each (normal price)');
  });

  it('offline shows the normal price, which is the one the kept sale takes, and says so', async () => {
    sell({ priceListId: 'w' }, { online: false });
    expect(screen.getByTestId('offline-normal-prices').textContent).toBe('With no internet this sale uses the normal prices, not a price list.');
    openSearch();
    await says('Test cable', 'UGX 1,000');
    fireEvent.click(await option('Test cable'));
    await waitFor(() => expect(document.querySelector('.line-card')?.textContent).toContain('UGX 1,000'));
    expect(retail.resolvePrices).not.toHaveBeenCalled();
    cleanup();
    sell({}, { online: false });
    expect(screen.queryByTestId('offline-normal-prices')).toBeNull();
  });
});

describe('the pictures on Sell', () => {
  it('show the price of the list too', async () => {
    sell({ priceListId: 'w' }, { pictures: true });
    expect(await screen.findByRole('button', { name: 'Test cable, UGX 800' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Test tape, UGX 500 (normal price)' })).toBeTruthy();
  });
});

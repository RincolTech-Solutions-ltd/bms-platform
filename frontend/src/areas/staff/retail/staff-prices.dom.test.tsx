// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import type { PriceList, Product, StockRow } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { OfflineProvider } from '../../../offline/offline-context';
import type { SavedPriceList } from '../../../offline/price-lists';
import type { Catalogue } from '../../../offline/store';
import { testOffline } from '../../../offline/test-kit';
import { StaffContext } from '../context';

// Issue #1808 (FR-RET-155, ADR-254): the prices of a list opened to staff beside the selling price, on My stock and on Prices and stock,
// for the piece and for each package, with nothing to change and no buying price; and the owner's switch that opens the list. Every
// name and figure is invented.

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return {
    ...real,
    useRouter: () => ({}),
    Link: ({ children, to, params: _params, search: _search, ...rest }: { children: unknown; to: string; params?: unknown; search?: unknown }) => <a href={to} {...rest}>{children as never}</a>,
  };
});
const listStock = vi.fn();
const updatePriceList = vi.fn();
const profitBands = vi.fn();
let serverLists: PriceList[] = [];
vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return {
    ...real,
    retail: {
      ...real.retail,
      listStock: (...a: unknown[]) => listStock(...a),
      stockedBranches: () => Promise.resolve([branch]),
      listPriceLists: () => Promise.resolve(serverLists),
      updatePriceList: (...a: unknown[]) => updatePriceList(...a),
      profitBands: () => profitBands(),
    },
  };
});

const { StockLines, StockTable } = await import('./stock');
const { PricesAndStockPage } = await import('./prices-and-stock');
const { ListCard, PriceLists } = await import('./price-lists');

const lists = { retail: ['price_lists', 'units'] };
const seller: Me = { ...mockMe('sales'), module_capabilities: lists };
const owner: Me = { ...mockMe('admin'), module_capabilities: lists };
const branch = seller.branches?.[0]?.id ?? '';
const box = { id: 'k', product_id: 'p1', unit_id: 'u-box', unit: 'box', factor: '10.000', active: true, sell_minor: 28_000 };
const bag = { ...box, id: 'k2', unit_id: 'u-bag', unit: 'bag', factor: '50.000', active: false };
const cable = { id: 'p1', code: 'T-1', description: 'Test cable', unit: 'metre', unit_id: 'u-m', sell_minor: 3_000, active: true, packs: [box, bag] } as Product;
const lamp = { id: 'p2', code: 'T-2', description: 'Test lamp', unit: 'piece', unit_id: 'u-p', sell_minor: 9_000, active: true } as Product;
const row = (p: Product): StockRow => ({ product_id: p.id, code: p.code, description: p.description, category: 'Test Lighting', unit: p.unit, qty: '20.000', negative: false, sell_minor: p.sell_minor });
const price = (unit_id: string, price_minor: number, min_qty = '0.000') => ({ product_id: 'p1', unit_id, min_qty, price_minor });
const wholesale = (staff: boolean, ...prices: SavedPriceList['prices']): SavedPriceList => ({ id: 'w', name: 'Wholesale', strict: false, ...(staff ? { staff: true } : {}), prices });
const open = wholesale(true, price('u-m', 2_500), price('u-m', 2_400, '100.000'), price('u-box', 24_000), price('u-bag', 110_000));
const copy = (...priceLists: SavedPriceList[]): Catalogue => ({ pricesAsOf: new Date().toISOString(), readAt: Date.now(), products: { [branch]: [cable, lamp] }, customers: [], priceLists, listsOff: false });

let phone = true;
beforeEach(() => {
  phone = true;
  serverLists = [];
  profitBands.mockResolvedValue({ version: 1, bands: [], sets: [] });
  vi.stubGlobal('matchMedia', (media: string) => ({ matches: phone && media === '(max-width: 719px)', media, addEventListener: () => undefined, removeEventListener: () => undefined }));
  listStock.mockImplementation(({ level }: { level?: string }) => Promise.resolve(level ? [] : [row(cable), row(lamp)]));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

const refresh = vi.fn();
const refreshLists = vi.fn();
function show(node: ReactNode, catalogue: Catalogue | null = copy(open), me: Me = seller) {
  const offline = testOffline(me, { catalogue });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch, chooseBranch: () => true }}><OfflineProvider value={offline && { ...offline, refresh, refreshLists }}>{node}</OfflineProvider></StaffContext.Provider>
    </QueryClientProvider>,
  );
}
const lineOf = async (name: string) => (await screen.findByText(name)).closest('.ps-line') as HTMLElement;

describe('My stock', () => {
  it('has the wholesale price beside the selling price, and in the opened row the price of each package', async () => {
    show(<StockLines data={[row(cable), row(lamp)]} showCost={false} />);
    const line = await lineOf('Test cable');
    expect(line.textContent).toContain('Sell UGX 3,000, Wholesale UGX 2,500 a metre');
    expect((await lineOf('Test lamp')).textContent).not.toContain('Wholesale');
    fireEvent.click(line);
    const prices = await screen.findByRole('list', { name: 'Prices of Test cable' });
    expect(within(prices).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Retail, one metreUGX 3,000', 'Wholesale, one metreUGX 2,500', 'Wholesale, from 100 metresUGX 2,400', 'Retail, one boxUGX 28,000', 'Wholesale, one boxUGX 24,000',
    ]);
    expect(document.body.textContent).not.toMatch(/buying price/i);
  });

  it('gives a package with no price of its own the one that follows from the single unit, as the sale does', async () => {
    show(<StockLines data={[row(cable)]} showCost={false} />, copy(wholesale(true, price('u-m', 2_500))));
    fireEvent.click(await lineOf('Test cable'));
    expect(within(await screen.findByRole('list', { name: 'Prices of Test cable' })).getByText('Wholesale, one box').closest('li')?.textContent).toContain('UGX 25,000');
  });

  it('says nothing of a list that is not opened to staff, or with no copy on the phone', async () => {
    for (const held of [copy(wholesale(false, price('u-m', 2_500))), null]) {
      show(<StockLines data={[row(cable)]} showCost={false} />, held);
      const line = await lineOf('Test cable');
      expect(line.textContent).toContain('Sell UGX 3,000 a metre');
      fireEvent.click(line);
      expect(document.body.textContent).not.toContain('Wholesale');
      expect(screen.queryByRole('list', { name: 'Prices of Test cable' })).toBeNull();
      cleanup();
    }
  });

  it('has them on a laptop too, under the selling price', async () => {
    phone = false;
    show(<StockTable rows={[row(cable)]} showCost={false} />);
    const cell = (await screen.findByText('UGX 3,000')).closest('td');
    expect(cell?.textContent).toBe('UGX 3,000Wholesale UGX 2,500Wholesale from 100 metres: UGX 2,400One box: UGX 28,000, Wholesale UGX 24,000');
  });
});

describe('an old copy', () => {
  const old = { ...copy(open), readAt: Date.now() - 3_600_000 };

  it('has only its lists read again when a stock page opens, never the items and customers', async () => {
    show(<StockLines data={[row(cable)]} showCost={false} />, old);
    await waitFor(() => expect(refreshLists).toHaveBeenCalledTimes(1));
    expect(refresh).not.toHaveBeenCalled();
  });

  it('is left alone for a shop with no price lists and for whoever does not sell', async () => {
    for (const me of [{ ...seller, module_capabilities: { retail: [] } }, { ...seller, permissions: ['retail.stock.read'] }]) {
      show(<StockLines data={[row(cable)]} showCost={false} />, old, me);
      await lineOf('Test cable');
      cleanup();
    }
    expect(refresh).not.toHaveBeenCalled();
    expect(refreshLists).not.toHaveBeenCalled();
  });
});

describe('Prices and stock', () => {
  it('has retail and wholesale side by side for a seller, and the prices of each package', async () => {
    show(<PricesAndStockPage />);
    const line = await lineOf('Test cable');
    await waitFor(() => expect(line.textContent).toContain('Selling price UGX 3,000Wholesale UGX 2,500'));
    expect(line.textContent).toContain('One box: UGX 28,000, Wholesale UGX 24,000');
    expect(document.querySelector('.ps-headings')?.getAttribute('data-columns')).toBe('3');
    // An item the list has no price for sells at its own.
    expect((await lineOf('Test lamp')).textContent).toContain('Wholesale Same');
    expect(screen.queryByRole('button', { name: /save|edit|change/i })).toBeNull();
  });

  it('has a column for the open list on a laptop, and none for a closed one', async () => {
    phone = false;
    show(<PricesAndStockPage />);
    expect((await screen.findByRole('columnheader', { name: 'Wholesale' }))).toBeTruthy();
    cleanup();
    show(<PricesAndStockPage />, copy(wholesale(false, price('u-m', 2_500))));
    await screen.findByText('Test cable');
    expect(screen.queryByRole('columnheader', { name: 'Wholesale' })).toBeNull();
  });
});

describe('the switch of the owner', () => {
  const list = { id: 'w', name: 'Wholesale', currency: 'UGX', strict: false, active: true, staff_may_use: false, current_items: 1, current_products: 1, version: 4 } as PriceList;
  const NAME = /^Everyone who sells can use these prices/;

  it('stands on the card of the list, off for a list that was there before, and is asked for by one tap', () => {
    const onChange = vi.fn();
    render(<ListCard list={list} selected={false} onOpen={() => undefined} onChange={onChange} />);
    const box_ = screen.getByRole('switch', { name: NAME }) as HTMLInputElement;
    expect(box_.checked).toBe(false);
    fireEvent.click(box_);
    expect(onChange).toHaveBeenCalledWith({ staff_may_use: true });
  });

  it('is not drawn for a list that is switched off, or when the server does not know it', () => {
    const { staff_may_use: _none, ...older } = list;
    for (const l of [{ ...list, active: false }, older as PriceList]) {
      render(<ListCard list={l} selected={false} onOpen={() => undefined} onChange={() => undefined} />);
      expect(screen.queryByRole('switch')).toBeNull();
      cleanup();
    }
  });

  it('says that staff may go down to the minimum profit, only on a list that has its own', async () => {
    const said = 'This list has its own minimum profit. Staff who may change a price can go below these prices, down to that minimum.';
    serverLists = [{ ...list, name: 'Test own' }, { ...list, id: 'n', name: 'Test none' }, { ...list, id: 'z', name: 'Test zero' }];
    profitBands.mockResolvedValue({ version: 1, bands: [{ from_cost_minor: 0, min_profit_minor: 100 }], sets: [
      { id: 's1', name: 'A', category_ids: [], price_list_ids: ['w'], bands: [{ from_cost_minor: 0, min_profit_minor: 100 }] },
      { id: 's2', name: 'B', category_ids: [], price_list_ids: ['z'], bands: [{ from_cost_minor: 0, min_profit_minor: 0 }] },
    ] });
    show(<PriceLists />, copy(), owner);
    expect((await screen.findByText(said)).closest('[data-testid="price-list-card"]')?.textContent).toContain('Test own');
    expect(screen.getAllByText(said)).toHaveLength(1);
  });

  it('is saved at once on the list with the version it was read at', async () => {
    serverLists = [list];
    updatePriceList.mockResolvedValue({ ...list, staff_may_use: true, version: 5 });
    show(<PriceLists />, copy(), owner);
    fireEvent.click(await screen.findByRole('switch', { name: NAME }));
    await waitFor(() => expect(updatePriceList).toHaveBeenCalledWith('w', 4, { staff_may_use: true }));
  });
});

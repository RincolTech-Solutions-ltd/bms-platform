// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import type { AllBranchesStock, StockRow } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { ALL_BRANCHES } from '../../../auth/branch';
import { StaffContext } from '../context';

// Prices and stock (issue #1384, FR-RET-142): one line per item with the quantity, the buying price and the selling price. The buying
// price is drawn only when the server sent it, an unset price is said in words, and every shop's quantity opens on a tap. Every
// name and figure below is invented.

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return {
    ...real,
    useRouter: () => ({}),
    Link: ({ children, to, params, search: _search, hash, ...rest }: { children: unknown; to: string; params?: Record<string, string>; search?: unknown; hash?: string }) => (
      <a href={to.replace(/\$(\w+)/g, (_, n: string) => params?.[n] ?? '') + (hash ? `#${hash}` : '')} {...rest}>{children as never}</a>
    ),
  };
});

const listStock = vi.fn();
const listStockAllBranches = vi.fn();
const findByBarcode = vi.fn();

vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return {
    ...real,
    retail: {
      ...real.retail,
      listStock: (...a: unknown[]) => listStock(...a),
      listStockAllBranches: (...a: unknown[]) => listStockAllBranches(...a),
      findByBarcode: (...a: unknown[]) => findByBarcode(...a),
      stockedBranches: () => Promise.resolve([shop]),
    },
  };
});

const { PricesAndStockPage } = await import('./prices-and-stock');
const { warningsOf } = await import('./item-lines');

const owner = mockMe('admin');
const seller = mockMe('sales');
const shop = owner.branches?.[0]?.id ?? '';

const row = (id: string, more: Partial<StockRow> = {}): StockRow => ({
  product_id: id, code: `T-${id}`, description: `Test Lamp ${id}`, category: 'Lamps', unit: 'piece', qty: '8.000', negative: false, sell_minor: 12000, cost_minor: 7000, ...more,
});
/** The row as the server sends it to someone without retail.profit.read: the field is not there. */
const noCost = ({ cost_minor: _cost, ...r }: StockRow): StockRow => r;

let phone = true;
beforeEach(() => {
  phone = true;
  vi.stubGlobal('matchMedia', (media: string) => ({ matches: phone && media === '(max-width: 719px)', media, addEventListener: () => undefined, removeEventListener: () => undefined }));
  listStock.mockImplementation(({ query }: { query: string }) => Promise.resolve(query ? [] : [row('A')]));
});

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

function show(me: Me = owner, branch: string = shop) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch, chooseBranch: () => true }}><PricesAndStockPage /></StaffContext.Provider>
    </QueryClientProvider>,
  );
}

const items = async () => (await screen.findByRole('list', { name: 'Items' }));
const line = async (name: string) => (await screen.findByText(name)).closest('.ps-line') as HTMLElement;
const type = (text: string) => fireEvent.change(screen.getByRole('searchbox'), { target: { value: text } });

describe('one shop', () => {
  it('shows the quantity, the buying price and the selling price, and a tap opens the item', async () => {
    show();
    const l = await line('Test Lamp A');
    expect(l.textContent).toBe('Test Lamp A In stock 8 piecesBuying price UGX 7,000Selling price UGX 12,000');
    expect(l.getAttribute('href')).toBe('/staff/retail/items/A');
    expect(screen.getAllByRole('button', { name: 'More about Average buying price' })).toHaveLength(1);
  });

  it('draws no buying price, heading, tip or warning for a seller, whose answer carries none', async () => {
    listStock.mockResolvedValue([noCost(row('A', { sell_minor: 5000 }))]);
    show(seller);
    expect((await line('Test Lamp A')).textContent).toBe('Test Lamp A In stock 8 piecesSelling price UGX 5,000');
    expect(document.querySelector('main')?.textContent).not.toMatch(/buying price|cost/i);
    expect(document.querySelector('.ps-headings')?.getAttribute('data-columns')).toBe('2');
    expect(screen.queryByRole('button', { name: /More about/ })).toBeNull();
  });

  it('asks for what My stock asks for with no filter, so inactive items are left out', async () => {
    show();
    await items();
    expect(listStock.mock.calls[0]?.[0]).toMatchObject({ branchId: shop, query: '' });
    expect(listStock.mock.calls[0]?.[0]).not.toHaveProperty('includeInactive');
  });

  it('says in words what is out of stock, has no price, is below zero or sells below its buying price', async () => {
    listStock.mockResolvedValue([
      row('Out', { qty: '0.000' }), row('Unpriced', { sell_minor: 0, cost_minor: 0 }), row('Minus', { qty: '-2.000', negative: true }),
      row('Loss', { sell_minor: 6000 }), row('Part', { qty: '2.500', unit: 'kg' }),
    ]);
    show();
    expect((await line('Test Lamp Out')).textContent).toContain('In stock Out of stock');
    const unpriced = await line('Test Lamp Unpriced');
    expect(unpriced.textContent).toContain('Buying price No price yetSelling price No price yet');
    expect(unpriced.textContent).not.toContain('Sells below');
    expect((await line('Test Lamp Minus')).textContent).toContain('-2 pieces');
    expect((await line('Test Lamp Minus')).textContent).toContain('Stock is below zero');
    expect((await line('Test Lamp Loss')).textContent).toContain('Sells below the buying price');
    expect((await line('Test Lamp Part')).textContent).toContain('2.5 k');
  });

  it('says what is free and what is kept for orders, and the quantity in packs, in the words of My stock', async () => {
    listStock.mockResolvedValue([row('Kept', { reserved_qty: '5.000' }), row('Packed', { qty: '127.000', standard_pack: { unit: 'Carton', factor: '24.000' } }), row('Loose', { qty: '7.000', standard_pack: { unit: 'Carton', factor: '24.000' } })]);
    show();
    expect((await line('Test Lamp Kept')).textContent).toContain('3 free, 5 kept for orders');
    const packed = (await line('Test Lamp Packed')).textContent;
    expect(packed).toContain('5 cartons and 7 pieces');
    expect(packed).toContain('In stock 127 pieces');
    expect((await line('Test Lamp Loose')).textContent).toBe('Test Lamp Loose In stock 7 piecesBuying price UGX 7,000Selling price UGX 12,000');
    cleanup();
    phone = false;
    show();
    const table = await screen.findByRole('table');
    expect(within(table).getByText('3 free, 5 kept for orders')).toBeTruthy();
    expect(within(table).getByText('5 cartons and 7 pieces')).toBeTruthy();
  });

  it('tells a person who may not buy stock that the owner adds items', async () => {
    listStock.mockResolvedValue([]);
    show(seller);
    expect(await screen.findByText(/Items show here once the owner adds them\./)).toBeTruthy();
    cleanup();
    show();
    expect(await screen.findByText(/Buy stock to add items\./)).toBeTruthy();
  });

  it('says so when the phone has no list and no network, instead of loading for ever', async () => {
    onlineManager.setOnline(false);
    show();
    expect(await screen.findByText('This list is not on this phone yet. It shows when you are online.')).toBeTruthy();
  });

  it('is a table on a laptop, the name opening the item', async () => {
    phone = false;
    show();
    const table = await screen.findByRole('table');
    expect(within(table).getAllByRole('columnheader').map((h) => h.getAttribute('aria-label') ?? h.textContent)).toEqual(['Item', 'In stock', 'Buying price', 'Selling price']);
    expect(within(table).getByRole('link', { name: 'Test Lamp A' }).getAttribute('href')).toBe('/staff/retail/items/A');
  });

  it('says that a price list customer may pay another price only while price lists are on', async () => {
    show();
    await items();
    expect(screen.queryByText(/price list/)).toBeNull();
    cleanup();
    show({ ...owner, module_capabilities: { retail: ['price_lists'] } } as Me);
    await items();
    expect(screen.getByText('Price list customers may pay another price.')).toBeTruthy();
  });
});

describe('the minimum profit (issue #1865)', () => {
  it('is one tap away for whoever may set it, and not shown to anyone else', async () => {
    show();
    await line('Test Lamp A');
    expect(screen.getByRole('link', { name: 'Set the minimum profit' }).getAttribute('href')).toBe('/staff/retail/settings#minimum-profit');
    cleanup();
    show(seller);
    await line('Test Lamp A');
    expect(screen.queryByRole('link', { name: 'Set the minimum profit' })).toBeNull();
  });
});

describe('the search', () => {
  it('narrows the list on the phone at once, then shows the answer of the server, which knows other names', async () => {
    let answer: (rows: StockRow[]) => void = () => undefined;
    listStock.mockImplementation(({ query }: { query: string }) => (query ? new Promise((done) => { answer = done; }) : Promise.resolve([row('A'), row('B')])));
    show();
    await items();
    type('lamp b');
    await waitFor(() => expect(within(screen.getByRole('list', { name: 'Items' })).getAllByRole('listitem')).toHaveLength(1));
    expect(await line('Test Lamp B')).toBeTruthy();
    answer([row('B'), row('C', { description: 'Test Torch' })]);
    expect(await line('Test Torch')).toBeTruthy();
  });

  it('finds an item by its barcode, that item alone', async () => {
    findByBarcode.mockResolvedValue({ product: { id: 'A', code: 'T-A' } });
    listStock.mockImplementation(({ query }: { query: string }) => Promise.resolve(query === 'T-A' ? [row('A'), row('A2')] : query ? [] : [row('A'), row('A2'), row('B')]));
    show();
    await items();
    type('6001234567890');
    expect(await line('Test Lamp A')).toBeTruthy();
    await waitFor(() => expect(within(screen.getByRole('list', { name: 'Items' })).getAllByRole('listitem')).toHaveLength(1));
  });

  it('offers a way out when nothing is found, once the server has answered', async () => {
    show();
    await items();
    type('zzz');
    fireEvent.click(await screen.findByRole('button', { name: 'Clear search' }).then(() => screen.getAllByRole('button', { name: 'Clear search' }).at(-1) as HTMLElement));
    expect(await line('Test Lamp A')).toBeTruthy();
  });

  it('searches the list it holds with no network, and never says an item does not exist', async () => {
    listStock.mockResolvedValue([row('A'), row('B')]);
    show();
    await items();
    onlineManager.setOnline(false);
    type('lamp b');
    await waitFor(() => expect(within(screen.getByRole('list', { name: 'Items' })).getAllByRole('listitem')).toHaveLength(1));
    type('zzz');
    expect(await screen.findByText('Not in the list kept on this phone. Search again when you are online.')).toBeTruthy();
    expect(screen.queryByText('Add it')).toBeNull();
  });
});

describe('every shop chosen', () => {
  const everywhere = (cost: boolean): AllBranchesStock => {
    const { qty: _qty, ...r } = row('A');
    const item = { ...r, total_qty: '5.000', negative: true, balances: [{ branch_id: 's1', qty: '7.000', negative: false }, { branch_id: 's2', qty: '-2.000', negative: true }] };
    if (!cost) delete item.cost_minor;
    return { branches: [{ id: 's1', name: 'Test Shop One' }, { id: 's2', name: 'Test Shop Two' }], items: [item], closed_branches: 1 };
  };

  it('shows the total, opens the quantity of each shop on a tap, and says what is not counted', async () => {
    listStockAllBranches.mockResolvedValue(everywhere(true));
    show(owner, ALL_BRANCHES);
    const l = await line('Test Lamp A');
    expect(l.textContent).toContain('In all shops 5 pieces');
    expect(l.textContent).toContain('Stock is below zero in a shop');
    expect(screen.getByText('1 closed shop with stock is not counted.')).toBeTruthy();
    expect(l.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(l);
    expect(l.getAttribute('aria-expanded')).toBe('true');
    const shops = screen.getByRole('list', { name: 'Test Lamp A in each shop' });
    expect(within(shops).getAllByRole('listitem').map((s) => s.textContent)).toEqual(['Test Shop One7 pieces', 'Test Shop Two-2 pieces, below zero']);
    expect(screen.getByRole('link', { name: 'Open Test Lamp A' }).getAttribute('href')).toBe('/staff/retail/items/A');
  });

  /** One item with these quantities, kept for orders after the slash: '7/5' is 7 in the shop with 5 kept. */
  const held = (...shops: string[]): AllBranchesStock => {
    const { qty: _qty, ...r } = row('A');
    const balances = shops.map((s, i) => {
      const [qty = '0', reserved] = s.split('/');
      return { branch_id: `s${i + 1}`, qty: `${qty}.000`, negative: qty.startsWith('-'), ...(reserved ? { reserved_qty: `${reserved}.000` } : {}) };
    });
    return { branches: shops.map((_, i) => ({ id: `s${i + 1}`, name: `Test Shop ${i + 1}` })), items: [{ ...r, total_qty: `${shops.reduce((sum, s) => sum + Number(s.split('/')[0]), 0)}.000`, negative: false, balances }], closed_branches: 0 };
  };

  it('is out of stock only when no shop has any: 4 in one and 4 below zero in another is a total of 0', async () => {
    listStockAllBranches.mockResolvedValue(held('4', '-4'));
    show(owner, ALL_BRANCHES);
    const l = await line('Test Lamp A');
    expect(l.textContent).toContain('In all shops 0 pieces');
    expect(l.textContent).toContain('Stock is below zero in a shop');
    expect(l.textContent).not.toContain('Out of stock');
    cleanup();
    listStockAllBranches.mockResolvedValue(held('0', '0'));
    show(owner, ALL_BRANCHES);
    expect((await line('Test Lamp A')).textContent).toContain('In all shops Out of stock');
  });

  it('says what is kept for orders in all and in each shop, a shop below zero taking nothing from what another has free', async () => {
    listStockAllBranches.mockResolvedValue(held('8/5', '6', '-2'));
    show(owner, ALL_BRANCHES);
    const l = await line('Test Lamp A');
    expect(l.textContent).toContain('In all shops 12 pieces');
    expect(l.textContent).toContain('9 free, 5 kept for orders');
    fireEvent.click(l);
    expect(within(screen.getByRole('list', { name: 'Test Lamp A in each shop' })).getAllByRole('listitem').map((s) => s.textContent)).toEqual([
      'Test Shop 18 pieces3 free, 5 kept for orders', 'Test Shop 26 pieces', 'Test Shop 3-2 pieces, below zero',
    ]);
  });

  it('has no buying price when the server left it out for want of the right at every shop', async () => {
    listStockAllBranches.mockResolvedValue(everywhere(false));
    show(owner, ALL_BRANCHES);
    expect((await line('Test Lamp A')).textContent).not.toContain('Buying price');
  });
});

it('is refused to a storekeeper, who sees no price anywhere (ADR-055)', () => {
  show({ ...owner, permissions: ['retail.stock.read', 'retail.stock.transfer'] } as Me);
  expect(screen.queryByRole('searchbox')).toBeNull();
  expect(listStock).not.toHaveBeenCalled();
});

it('never calls an unset price a loss, and never warns without a buying price', () => {
  expect(warningsOf({ qty: '1.000', sell: 0, cost: 500 })).toEqual([]);
  expect(warningsOf({ qty: '1.000', sell: 400 })).toEqual([]);
  expect(warningsOf({ qty: '1.000', sell: 500, cost: 500 })).toEqual([]);
  expect(warningsOf({ qty: '-1.000', sell: 400, cost: 500 })).toEqual(['Stock is below zero', 'Sells below the buying price']);
});

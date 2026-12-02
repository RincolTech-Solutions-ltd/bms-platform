// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Product } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';
import { PICKER_LABEL } from '../../../test-utils/item-picker';

// Issue #999: the phone's item picker reads every active item of the branch once, shows them all before anything is typed, filters
// them on each key (words in any order, name and code, any case), windows the rows, reads the list again when it opens past 2
// minutes, and falls back to the server's search when the list cannot be read. Fabricated items.

vi.setConfig({ testTimeout: 30000 });

const listProducts = vi.fn();
const listAllProducts = vi.fn();
const item = (i: number): Product => ({ id: `id-${i}`, code: `TST-${String(i).padStart(4, '0')}`, description: i % 2 === 0 ? `Test Blue Widget ${i}` : `Test Red Gadget ${i}`, unit: 'piece', sell_minor: 1000 + i, active: true, qty: '5.000' });
const many = (n: number) => Array.from({ length: n }, (_, i) => item(i + 1));

vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return { ...real, retail: { listProducts: (...a: unknown[]) => listProducts(...a), listAllProducts: (...a: unknown[]) => listAllProducts(...a) } };
});

const { ProductPicker } = await import('./ui');
const me = mockMe('sales');
const branch = me.branches?.[0]?.id ?? '';

function phone(on: boolean) {
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: on && query.includes('max-width: 719px'), media: query, addEventListener: () => undefined, removeEventListener: () => undefined })));
}
let client: QueryClient;
function open(onAdd: (p: Product) => void = () => undefined) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch, chooseBranch: () => undefined }}>
        <ProductPicker id="t-search" branchId={branch} showPrice onAdd={onAdd} />
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
}
const trigger = () => screen.getByRole('button', { name: /by name, code or category/ });
const box = () => screen.getByRole('combobox', { name: PICKER_LABEL }) as HTMLInputElement;
const typeIn = (text: string) => fireEvent.change(box(), { target: { value: text } });
const rows = () => screen.queryAllByRole('option').filter((o) => o.tagName !== 'OPTION');

beforeEach(() => {
  phone(true);
  listAllProducts.mockImplementation(() => Promise.resolve(many(6)));
  listProducts.mockImplementation(() => Promise.resolve([item(1)]));
});
afterEach(async () => {
  cleanup();
  await new Promise((r) => setTimeout(r, 30));
  listProducts.mockReset();
  listAllProducts.mockReset();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the phone item picker with the whole list (issue #999)', () => {
  it('reads the list before the picker opens and shows every item before anything is typed', async () => {
    open();
    await waitFor(() => expect(listAllProducts).toHaveBeenCalledTimes(1));
    expect(listAllProducts.mock.calls[0]?.[0]).toMatchObject({ branchId: branch });
    fireEvent.click(trigger());
    expect(box().value).toBe('');
    await waitFor(() => expect(rows()).toHaveLength(6));
    expect(rows()[0]?.textContent).toContain('Test Blue Widget 2');
    // No search is sent to the server for a key.
    typeIn('red');
    expect(listProducts).not.toHaveBeenCalled();
  });

  it('filters at once on each key: words in any order, on the name and the code, any case', async () => {
    open();
    fireEvent.click(trigger());
    await waitFor(() => expect(rows()).toHaveLength(6));
    typeIn('GADGET red');
    expect(rows().map((r) => r.textContent?.slice(0, 22))).toEqual(['Test Red Gadget 1 (TST', 'Test Red Gadget 3 (TST', 'Test Red Gadget 5 (TST']);
    typeIn('tst-0004');
    expect(rows()).toHaveLength(1);
    expect(rows()[0]?.textContent).toContain('Test Blue Widget 4');
    typeIn('red blue');
    expect(rows()).toHaveLength(0);
    expect(screen.getAllByText('No item matches "red blue".').length).toBeGreaterThan(0);
    // Clearing the box brings the whole list back.
    typeIn('');
    expect(rows()).toHaveLength(6);
  });

  it('adds the tapped row, then the next opening has the whole list again', async () => {
    const onAdd = vi.fn();
    open(onAdd);
    fireEvent.click(trigger());
    await waitFor(() => expect(rows()).toHaveLength(6));
    typeIn('widget 4');
    fireEvent.click(rows()[0] as HTMLElement);
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onAdd.mock.calls[0]?.[0]).toMatchObject({ id: 'id-4' });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(trigger());
    expect(box().value).toBe('');
    expect(rows()).toHaveLength(6);
  });

  it('draws only the rows in view of a list of 5,000, and each key filters it', async () => {
    listAllProducts.mockImplementation(() => Promise.resolve(many(5000)));
    open();
    fireEvent.click(trigger());
    await waitFor(() => expect(rows().length).toBeGreaterThan(5));
    expect(rows().length).toBeLessThan(40);
    expect(rows()[0]?.getAttribute('aria-setsize')).toBe('5000');
    expect(rows()[0]?.getAttribute('aria-posinset')).toBe('1');
    const start = performance.now();
    typeIn('gadget 49');
    const took = performance.now() - start;
    expect(rows().length).toBeLessThan(40);
    const wanted = many(5000).filter((p) => p.description?.includes('Gadget') && `${p.description} ${p.code}`.includes('49')).length;
    expect(rows()[0]?.getAttribute('aria-setsize')).toBe(String(wanted));
    expect(took).toBeLessThan(500);
  });

  it('reads the list again when the picker opens past 2 minutes, not before', async () => {
    open();
    await waitFor(() => expect(listAllProducts).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 50));
    vi.useFakeTimers({ toFake: ['Date'] });
    fireEvent.click(trigger());
    fireEvent.keyDown(box(), { key: 'Escape' });
    expect(listAllProducts).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 121_000);
    fireEvent.click(trigger());
    await waitFor(() => expect(listAllProducts).toHaveBeenCalledTimes(2));
  });

  it('reads the list again after a sale or a stock change invalidates the items', async () => {
    open();
    await waitFor(() => expect(listAllProducts).toHaveBeenCalledTimes(1));
    await act(async () => { await client.invalidateQueries({ queryKey: ['retail', 'products'] }); });
    await waitFor(() => expect(listAllProducts).toHaveBeenCalledTimes(2));
  });

  it('keeps the list it holds when the read fails, and asks the server per term when it holds none', async () => {
    listAllProducts.mockImplementation(() => Promise.reject(new Error('offline')));
    open();
    fireEvent.click(trigger());
    typeIn('gadget');
    await waitFor(() => expect(listProducts).toHaveBeenCalled());
    expect((await screen.findAllByRole('option')).length).toBeGreaterThan(0);
  });

  it('on a wider screen still searches the server per term and never reads the whole list', async () => {
    phone(false);
    open();
    fireEvent.change(screen.getByRole('combobox', { name: PICKER_LABEL }), { target: { value: 'red' } });
    await waitFor(() => expect(listProducts).toHaveBeenCalled());
    expect(listAllProducts).not.toHaveBeenCalled();
  });
});

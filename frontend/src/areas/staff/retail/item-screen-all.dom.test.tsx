// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Product } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';
import { PICKER_LABEL } from '../../../test-utils/item-picker';
import { OfflineProvider, type Offline } from '../../../offline/offline-context';
import { testConnectivity } from '../../../offline/test-kit';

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

const { ProductPicker, ALL_ITEMS_KEY } = await import('./ui');
const me = mockMe('sales');
const branch = me.branches?.[0]?.id ?? '';

function phone(on: boolean) {
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: on && query.includes('max-width: 719px'), media: query, addEventListener: () => undefined, removeEventListener: () => undefined })));
}
let client: QueryClient;
/** The picker with a screen that offers something once a search found nothing (issue #1746). */
function Picker({ onAdd, withOffer }: { onAdd: (p: Product) => void; withOffer: boolean }) {
  const [missing, setMissing] = useState<{ term: string } | null>(null);
  return (
    <>
      <ProductPicker id="t-search" branchId={branch} showPrice onAdd={onAdd} onNotFound={withOffer ? setMissing : undefined} />
      {missing && <p data-testid="create-offer">Create {missing.term}</p>}
    </>
  );
}
function open(onAdd: (p: Product) => void = () => undefined, offline: Offline | null = null, withOffer = false) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <OfflineProvider value={offline}>
        <StaffContext.Provider value={{ me, branch, chooseBranch: () => undefined }}>
          <Picker onAdd={onAdd} withOffer={withOffer} />
        </StaffContext.Provider>
      </OfflineProvider>
    </QueryClientProvider>,
  );
}
const refresh = vi.fn();
/** The offline copy of the phone (ADR-067) with the items of `branch`, read `ageMs` ago, online or not. */
function copyOf(items: Product[], ageMs = 0, online = true, products: Record<string, Product[]> = { [branch]: items }): Offline {
  return { scope: 'test', connectivity: testConnectivity(online), catalogue: { pricesAsOf: new Date(Date.now() - ageMs).toISOString(), products, customers: [] }, refresh: () => { refresh(); return Promise.resolve(); } } as unknown as Offline;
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

describe('the phone item picker on the offline copy (issue #999, ADR-067)', () => {
  beforeEach(() => refresh.mockReset());

  it('lists and filters the copy on the phone, online or offline, and fetches nothing', async () => {
    for (const online of [true, false]) {
      cleanup();
      listAllProducts.mockClear();
      listProducts.mockClear();
      open(undefined, copyOf(many(6), 0, online));
      fireEvent.click(trigger());
      expect(rows()).toHaveLength(6);
      typeIn('gadget red');
      expect(rows()).toHaveLength(3);
      typeIn('tst-0002');
      expect(rows()).toHaveLength(1);
      await new Promise((r) => setTimeout(r, 30));
      expect(listAllProducts).not.toHaveBeenCalled();
      expect(listProducts).not.toHaveBeenCalled();
    }
  });

  it('shows only the items of this branch, never another branch\'s stock', () => {
    open(undefined, copyOf([], 0, true, { [branch]: many(2), other: many(6) }));
    fireEvent.click(trigger());
    expect(rows()).toHaveLength(2);
  });

  it('adds the tapped item with the time the copy was made', () => {
    const onAdd = vi.fn();
    const offline = copyOf(many(3), 60_000);
    open(onAdd, offline);
    fireEvent.click(trigger());
    fireEvent.click(rows()[0] as HTMLElement);
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onAdd.mock.calls[0]?.[1]).toBe(Date.parse(offline.catalogue?.pricesAsOf ?? ''));
  });

  it('refreshes the copy through its own path when the picker opens past 2 minutes, not before', () => {
    open(undefined, copyOf(many(3), 10_000));
    fireEvent.click(trigger());
    expect(refresh).not.toHaveBeenCalled();
    cleanup();
    open(undefined, copyOf(many(3), 130_000));
    fireEvent.click(trigger());
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('does not start a second refresh of the copy while one is on its way', async () => {
    let finish: () => void = () => undefined;
    const slow = copyOf(many(3), 130_000);
    (slow as unknown as { refresh: () => Promise<void> }).refresh = () => { refresh(); return new Promise<void>((done) => { finish = done; }); };
    open(undefined, slow);
    fireEvent.click(trigger());
    fireEvent.keyDown(box(), { key: 'Escape' });
    fireEvent.click(trigger());
    expect(refresh).toHaveBeenCalledTimes(1);
    finish();
    await act(async () => undefined);
    fireEvent.keyDown(box(), { key: 'Escape' });
    fireEvent.click(trigger());
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('refreshes the copy once after an invalidation and settles (no loop)', async () => {
    open(undefined, copyOf(many(3), 10_000));
    await new Promise((r) => setTimeout(r, 50));
    await act(async () => { await client.invalidateQueries({ queryKey: ['retail', 'products'] }); });
    await new Promise((r) => setTimeout(r, 200));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('does not refresh an old copy while offline', () => {
    open(undefined, copyOf(many(3), 130_000, false));
    fireEvent.click(trigger());
    expect(refresh).not.toHaveBeenCalled();
  });

  it('refreshes the copy after a sale or a stock change invalidates the items, and not on mount', async () => {
    open(undefined, copyOf(many(3), 10_000));
    await new Promise((r) => setTimeout(r, 50));
    expect(refresh).not.toHaveBeenCalled();
    await act(async () => { await client.invalidateQueries({ queryKey: ['retail', 'products'] }); });
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  });

  it('keeps the copy as the list when a branch has no items, and confirms a miss with the server before offering to create, with no full read', async () => {
    listProducts.mockImplementation(() => Promise.resolve([]));
    open(undefined, copyOf([], 0, true), true);
    fireEvent.click(trigger());
    typeIn('gadget');
    expect(rows()).toHaveLength(0);
    // Not yet: the list may be behind the server, so the offer waits for the server's answer.
    expect(screen.queryByTestId('create-offer')).toBeNull();
    await waitFor(() => expect(screen.getByTestId('create-offer')).toBeTruthy());
    expect(listProducts).toHaveBeenCalledTimes(1);
    expect(listProducts.mock.calls[0]?.[0]).toMatchObject({ query: 'gadget', branchId: branch });
    expect(listAllProducts).not.toHaveBeenCalled();
  });

  it('shows an item the server has and the copy lacks, and does not offer to create it', async () => {
    const fresh: Product = { ...item(77), description: 'Test Bulb 12W', code: 'TST-0077' };
    listProducts.mockImplementation(() => Promise.resolve([fresh]));
    const onAdd = vi.fn();
    open(onAdd, copyOf(many(6), 60_000), true);
    fireEvent.click(trigger());
    typeIn('bulb 12w');
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0]?.textContent).toContain('Test Bulb 12W');
    expect(screen.queryByTestId('create-offer')).toBeNull();
    fireEvent.click(rows()[0] as HTMLElement);
    expect(onAdd.mock.calls[0]?.[0]).toMatchObject({ id: 'id-77' });
  });

  it('offers to create when the server also has no such item', async () => {
    listProducts.mockImplementation(() => Promise.resolve([]));
    open(undefined, copyOf(many(6), 60_000), true);
    fireEvent.click(trigger());
    typeIn('bulb 12w');
    await waitFor(() => expect(screen.getByTestId('create-offer')).toBeTruthy());
  });

  it('never offers to create from an old answer: a term asked before is asked again, and the offer waits for the new answer', async () => {
    listProducts.mockImplementation(() => Promise.resolve([]));
    open(undefined, copyOf(many(6), 60_000), true);
    fireEvent.click(trigger());
    typeIn('bulb 12w');
    await waitFor(() => expect(screen.getByTestId('create-offer')).toBeTruthy());
    typeIn('');
    expect(screen.queryByTestId('create-offer')).toBeNull();
    // Another phone added the item meanwhile; the second answer is slow.
    let answer: (items: Product[]) => void = () => undefined;
    listProducts.mockImplementation(() => new Promise<Product[]>((done) => { answer = done; }));
    typeIn('bulb 12w');
    await waitFor(() => expect(listProducts).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId('create-offer')).toBeNull();
    answer([{ ...item(77), description: 'Test Bulb 12W', code: 'TST-0077' }]);
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(screen.queryByTestId('create-offer')).toBeNull();
  });

  it('says it could not check the server when the check fails, and makes no offer', async () => {
    listProducts.mockImplementation(() => Promise.reject(new Error('weak link')));
    open(undefined, copyOf(many(6), 60_000), true);
    fireEvent.click(trigger());
    typeIn('bulb 12w');
    await waitFor(() => expect(screen.getAllByText(/Could not check the server/).length).toBeGreaterThan(0));
    expect(screen.queryByTestId('create-offer')).toBeNull();
  });

  it('offline, offers to create from the copy at once and asks nothing', async () => {
    open(undefined, copyOf(many(6), 60_000, false), true);
    fireEvent.click(trigger());
    typeIn('bulb 12w');
    expect(screen.getByTestId('create-offer')).toBeTruthy();
    await new Promise((r) => setTimeout(r, 400));
    expect(listProducts).not.toHaveBeenCalled();
  });

  it('does not loop: one invalidation makes one refresh, and the refresh invalidates nothing', async () => {
    open(undefined, copyOf(many(3), 10_000));
    await new Promise((r) => setTimeout(r, 50));
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    await act(async () => { await client.invalidateQueries({ queryKey: ['retail', 'products'] }); });
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 400));
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it('sorts the saved list once, not on each key', () => {
    const offline = copyOf(many(5000), 0, false);
    open(undefined, offline);
    fireEvent.click(trigger());
    // Only a sort of the whole list counts; React and the rows sort small arrays of their own.
    const sizes: number[] = [];
    const real = Array.prototype.sort;
    const sort = vi.spyOn(Array.prototype, 'sort').mockImplementation(function (this: unknown[], ...args: Parameters<typeof real>) {
      sizes.push(this.length);
      return real.apply(this, args);
    });
    try {
      for (const t of ['g', 'ga', 'gad', 'gadg', 'gadge', 'gadget', 'gadget 4']) typeIn(t);
    } finally {
      sort.mockRestore();
    }
    expect(sizes.filter((n) => n >= 1000)).toEqual([]);
    expect(rows().length).toBeGreaterThan(0);
  });

  it('shows no stock for an item of another branch in the saved fallback', () => {
    open(undefined, copyOf([], 0, false, { other: many(3) }));
    fireEvent.click(trigger());
    expect(screen.queryAllByTestId('stock-warning')).toHaveLength(0);
  });
});

describe('the phone item picker with the whole list (issue #999)', () => {
  it('reads the list when the picker opens, not before, and shows every item before anything is typed', async () => {
    open();
    await new Promise((r) => setTimeout(r, 50));
    expect(listAllProducts).not.toHaveBeenCalled();
    fireEvent.click(trigger());
    await waitFor(() => expect(listAllProducts).toHaveBeenCalledTimes(1));
    expect(listAllProducts.mock.calls[0]?.[0]).toMatchObject({ branchId: branch });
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
    listProducts.mockImplementation(() => Promise.resolve([]));
    typeIn('red blue');
    expect(rows()).toHaveLength(0);
    // A miss in the held list is confirmed with the server before it says so.
    await waitFor(() => expect(screen.getAllByText('No item matches "red blue".').length).toBeGreaterThan(0));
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
    // Issue #1544: each word only at the start of a word of the name, never inside the code.
    const wanted = many(5000).filter((p) => p.description?.includes('Gadget') && (p.description ?? '').split(' ').some((w) => w.startsWith('49'))).length;
    expect(rows()[0]?.getAttribute('aria-setsize')).toBe(String(wanted));
    expect(took).toBeLessThan(500);
  });

  it('reads the list again when the picker opens past 2 minutes, not before', async () => {
    open();
    fireEvent.click(trigger());
    await waitFor(() => expect(listAllProducts).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 50));
    vi.useFakeTimers({ toFake: ['Date'] });
    fireEvent.keyDown(box(), { key: 'Escape' });
    expect(listAllProducts).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 121_000);
    fireEvent.click(trigger());
    await waitFor(() => expect(listAllProducts).toHaveBeenCalledTimes(2));
  });

  it('reads the list again after a sale or a stock change invalidates the items', async () => {
    open();
    fireEvent.click(trigger());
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

  it('never holds a partial list: a drop on page 4 of 6 caches nothing, asks the server per term, and never offers to create from the pages read', async () => {
    // The API fails the whole read on a dropped page (retail.test.ts), so the picker gets an error and no pages.
    listAllProducts.mockImplementation(() => Promise.reject(new Error('page 4 of 6 dropped')));
    listProducts.mockImplementation(() => Promise.resolve([item(5)]));
    open(undefined, null, true);
    fireEvent.click(trigger());
    await waitFor(() => expect(listAllProducts).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(client.getQueryState([...ALL_ITEMS_KEY, branch])?.status).toBe('error'));
    expect(client.getQueryData([...ALL_ITEMS_KEY, branch])).toBeUndefined();
    // An item that would sit on page 5 is found by the server's search, and no "not found" offer is made for it.
    typeIn('Red Gadget 5');
    await waitFor(() => expect(listProducts).toHaveBeenCalled());
    expect(listProducts.mock.calls.at(-1)?.[0]).toMatchObject({ query: 'Red Gadget 5', branchId: branch });
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(screen.queryByTestId('create-offer')).toBeNull();
  });

  it('offers to create only on the server\'s own answer while the list cannot be read', async () => {
    listAllProducts.mockImplementation(() => Promise.reject(new Error('page 4 of 6 dropped')));
    listProducts.mockImplementation(() => Promise.resolve([]));
    open(undefined, null, true);
    fireEvent.click(trigger());
    await waitFor(() => expect(client.getQueryState([...ALL_ITEMS_KEY, branch])?.status).toBe('error'));
    typeIn('Nothing like this');
    await waitFor(() => expect(screen.getByTestId('create-offer')).toBeTruthy());
    expect(listProducts).toHaveBeenCalled();
  });

  it('reads the whole list again after a drop, and then filters it on the phone', async () => {
    listAllProducts.mockImplementationOnce(() => Promise.reject(new Error('page 4 of 6 dropped'))).mockImplementation(() => Promise.resolve(many(6)));
    open(undefined, null, true);
    fireEvent.click(trigger());
    // The one retry of the whole read succeeds.
    await waitFor(() => expect(rows()).toHaveLength(6));
    expect(listAllProducts).toHaveBeenCalledTimes(2);
    typeIn('Test Red Gadget 3');
    expect(rows()).toHaveLength(1);
    expect(listProducts).not.toHaveBeenCalled();
  });

  it('on a wider screen still searches the server per term and never reads the whole list', async () => {
    phone(false);
    open();
    fireEvent.change(screen.getByRole('combobox', { name: PICKER_LABEL }), { target: { value: 'red' } });
    await waitFor(() => expect(listProducts).toHaveBeenCalled());
    expect(listAllProducts).not.toHaveBeenCalled();
  });
});

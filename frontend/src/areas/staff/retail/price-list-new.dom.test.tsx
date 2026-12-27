// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PriceList, Product } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { router as appRouter } from '../../../app/router';
import { StaffContext } from '../context';

// A new price list named like an item (issue #1345). An owner meant to add wholesale prices for a few items and made one list
// per item instead. Before a list is made, a name that is an item's name or code asks whether a price for that item was
// meant, in the list it most likely belongs in, with that as the main button; a new list of that name stays one tap away.
// Every name and amount is fabricated.

vi.setConfig({ testTimeout: 20000 });

const listProducts = vi.fn();
const createPriceList = vi.fn();

vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return {
    ...real,
    retail: { ...real.retail, listProducts: (...a: unknown[]) => listProducts(...a), createPriceList: (...a: unknown[]) => createPriceList(...a) },
  };
});

const { AddPriceForm, ListCard, LOOKUP_MS, NewListForm, PriceLists } = await import('./price-lists');
const { itemNamed, singleItemHint, usualList } = await import('./price-list-state');

afterEach(() => {
  cleanup();
  listProducts.mockReset();
  createPriceList.mockReset();
});

const blender: Product = { id: 'p1', code: 'TST-0042', description: 'Test blender 2L', unit: 'piece', unit_id: 'u-piece', sell_minor: 90_000, active: true };
const kettle: Product = { id: 'p2', code: 'TST-0043', description: 'Test kettle', unit: 'piece', unit_id: 'u-piece', sell_minor: 40_000, active: true };
const wholesale: PriceList = { id: 'l1', name: 'Wholesale', currency: 'UGX', strict: false, active: true, current_items: 12, version: 1 };
const shopA: PriceList = { id: 'l2', name: 'Shop A list', currency: 'UGX', strict: false, active: true, current_items: 30, version: 1 };

describe('the item a new list is named after', () => {
  it('matches the item name whatever the case, spacing or punctuation', () => {
    expect(itemNamed('test BLENDER 2l', [kettle, blender])).toBe(blender);
    expect(itemNamed('  Test-blender, 2L ', [blender])).toBe(blender);
  });

  it('matches with accents aside, as the server folds them', () => {
    const cafe = { ...kettle, description: 'Café crème' };
    expect(itemNamed('cafe creme', [cafe])).toBe(cafe);
    expect(itemNamed('CAFÉ CRÈME', [{ ...kettle, description: 'Cafe creme' }])).toBeTruthy();
  });

  it('matches one of the item\'s other names', () => {
    const other = { ...kettle, also_called: ['Test jug kettle'] };
    expect(itemNamed('test jug kettle', [blender, other])).toBe(other);
  });

  it('matches the item code', () => {
    expect(itemNamed('tst-0043', [blender, kettle])).toBe(kettle);
  });

  it('matches nothing for a real list name, a part of a name or an empty name', () => {
    expect(itemNamed('Supermarkets', [blender, kettle])).toBeUndefined();
    expect(itemNamed('Test blender', [blender])).toBeUndefined();
    expect(itemNamed('  ', [blender])).toBeUndefined();
  });
});

describe('the list a price most likely belongs in', () => {
  it('is Wholesale when there is one, even with fewer prices', () => {
    expect(usualList([shopA, wholesale])).toBe(wholesale);
  });

  it('is otherwise the list with the most prices, skipping lists switched off and the list left out', () => {
    const small = { ...shopA, id: 'l3', name: 'Small', current_items: 2 };
    expect(usualList([small, shopA])).toBe(shopA);
    expect(usualList([small, { ...shopA, active: false }])).toBe(small);
    expect(usualList([small, shopA], 'l2')).toBe(small);
    expect(usualList([])).toBeUndefined();
  });
});

describe('the hint on a list made for one item', () => {
  const one = { ...shopA, id: 'l9', name: 'Test blender 2L', current_items: 1, current_products: 1 };

  it('shows on a list named after its one item when the business has another list, naming the usual list', () => {
    expect(singleItemHint(one, [wholesale, one], blender)).toBe('Only one item: if it belongs in Wholesale, price it there and switch this list off.');
    expect(singleItemHint({ ...one, name: 'blender' }, [wholesale, one], blender)).toContain('Wholesale');
    expect(singleItemHint({ ...one, name: 'Test blender 2L wholesale' }, [wholesale, one], blender)).toContain('Wholesale');
    expect(singleItemHint({ ...one, name: 'tst-0042' }, [wholesale, one], blender)).toContain('Wholesale');
  });

  it('stays within a help line of 90 characters, also beside a list with a long name', () => {
    const long = singleItemHint(one, [{ ...wholesale, name: 'Wholesale for the shops upcountry' }, one], blender);
    expect(long).toBe('Only one item: if it belongs in another list, price it there and switch this list off.');
    expect(long?.length).toBeLessThanOrEqual(90);
  });

  it('counts items, not prices: one item priced by the piece and by the carton still shows it', () => {
    expect(singleItemHint({ ...one, current_items: 2 }, [wholesale, one], blender)).toContain('Only one item');
    expect(singleItemHint({ ...one, current_items: 2, current_products: 2 }, [wholesale, one], blender)).toBeNull();
  });

  // Issue #1610: a real list with its first item, priced by the metre and by the roll, was told to be switched off.
  it('says nothing on a list with a name of its own, or while its item is not known', () => {
    const begun = { ...wholesale, current_items: 2, current_products: 1 };
    expect(singleItemHint(begun, [begun, shopA], blender)).toBeNull();
    expect(singleItemHint({ ...shopA, current_items: 1, current_products: 1 }, [wholesale, shopA], blender)).toBeNull();
    expect(singleItemHint(one, [wholesale, one], undefined)).toBeNull();
  });

  it('stays away from the only list, a list with more prices, an empty list and a list switched off', () => {
    expect(singleItemHint(one, [one], blender)).toBeNull();
    expect(singleItemHint(one, [{ ...wholesale, active: false }, one], blender)).toBeNull();
    expect(singleItemHint(wholesale, [wholesale, one], blender)).toBeNull();
    expect(singleItemHint({ ...one, current_items: 0, current_products: 0 }, [wholesale, one], blender)).toBeNull();
    expect(singleItemHint({ ...one, active: false }, [wholesale, one], blender)).toBeNull();
  });
});

describe('making a new list', () => {
  const draw = (lists: PriceList[]) => {
    const onMade = vi.fn();
    const onAddPrice = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}>
        <NewListForm lists={lists} onMade={onMade} onAddPrice={onAddPrice} />
      </QueryClientProvider>,
    );
    const name = screen.getByLabelText('Name', { exact: true });
    return { onMade, onAddPrice, name };
  };
  const submit = (name: HTMLElement, text: string) => {
    fireEvent.change(name, { target: { value: text } });
    fireEvent.click(screen.getByRole('button', { name: 'Add price list' }));
  };

  it('asks first when the name is an item, with adding a price to the usual list as the main button', async () => {
    listProducts.mockResolvedValue([blender]);
    const { onAddPrice, name } = draw([shopA, wholesale]);
    submit(name, 'Test blender 2L');
    const ask = await screen.findByRole('group', { name: 'Did you mean to add a price for Test blender 2L to Wholesale?' });
    const yes = screen.getByRole('button', { name: 'Add a price to Wholesale' });
    expect(yes.className).toBe('rt-primary');
    expect(document.activeElement).toBe(yes);
    expect(screen.getByRole('button', { name: 'Make a new list named Test blender 2L' }).className).toContain('btn-ghost');
    expect(ask).toBeTruthy();
    expect(listProducts).toHaveBeenCalledWith(expect.objectContaining({ query: 'Test blender 2L' }));
    expect(createPriceList).not.toHaveBeenCalled();
    fireEvent.click(yes);
    expect(onAddPrice).toHaveBeenCalledWith(blender, wholesale);
    expect(createPriceList).not.toHaveBeenCalled();
  });

  it('asks too when the name is an item code', async () => {
    listProducts.mockResolvedValue([kettle]);
    const { name } = draw([wholesale]);
    submit(name, 'tst-0043');
    expect(await screen.findByText('Did you mean to add a price for Test kettle to Wholesale?')).toBeTruthy();
  });

  it('still makes the list of that name when the owner says so', async () => {
    listProducts.mockResolvedValue([blender]);
    createPriceList.mockResolvedValue({ ...shopA, id: 'l5', name: 'Test blender 2L' });
    const { onMade, onAddPrice, name } = draw([wholesale]);
    submit(name, 'Test blender 2L');
    fireEvent.click(await screen.findByRole('button', { name: 'Make a new list named Test blender 2L' }));
    await waitFor(() => expect(onMade).toHaveBeenCalled());
    expect(createPriceList).toHaveBeenCalledWith({ name: 'Test blender 2L', strict: false });
    expect(onAddPrice).not.toHaveBeenCalled();
  });

  it('makes a list at once when its name is no item', async () => {
    listProducts.mockResolvedValue([blender]);
    createPriceList.mockResolvedValue({ ...shopA, id: 'l6', name: 'Supermarkets' });
    const { onMade, name } = draw([wholesale]);
    submit(name, 'Supermarkets');
    await waitFor(() => expect(onMade).toHaveBeenCalled());
    expect(screen.queryByRole('group')).toBeNull();
  });

  it('makes the first list without asking, as there is no list to add a price to', async () => {
    createPriceList.mockResolvedValue({ ...wholesale });
    const { onMade, name } = draw([]);
    submit(name, 'Test blender 2L');
    await waitFor(() => expect(onMade).toHaveBeenCalled());
    expect(listProducts).not.toHaveBeenCalled();
  });

  it('makes the list as asked when the item search fails', async () => {
    listProducts.mockRejectedValue(new Error('offline'));
    createPriceList.mockResolvedValue({ ...shopA, id: 'l7', name: 'Test blender 2L' });
    const { onMade, name } = draw([wholesale]);
    submit(name, 'Test blender 2L');
    await waitFor(() => expect(onMade).toHaveBeenCalled());
  });

  it('makes the list as asked when the item search takes too long', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let signal: AbortSignal | undefined;
      listProducts.mockImplementation((q: { signal?: AbortSignal }) => { signal = q.signal; return new Promise(() => undefined); });
      createPriceList.mockResolvedValue({ ...shopA, id: 'l8', name: 'Test blender 2L' });
      const { onMade, name } = draw([wholesale]);
      submit(name, 'Test blender 2L');
      await vi.advanceTimersByTimeAsync(LOOKUP_MS + 10);
      await waitFor(() => expect(onMade).toHaveBeenCalled());
      expect(signal?.aborted).toBe(true);
      expect(screen.queryByRole('group')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('drops the question once the name is changed', async () => {
    listProducts.mockResolvedValue([blender]);
    const { name } = draw([wholesale]);
    submit(name, 'Test blender 2L');
    await screen.findByRole('group');
    fireEvent.change(name, { target: { value: 'Test blender 2L stock' } });
    expect(screen.queryByRole('group')).toBeNull();
    expect(screen.getByRole('button', { name: 'Add price list' })).toBeTruthy();
  });
});

describe('the focus after a move (review of #1346)', () => {
  it('puts the focus on a list that moved, opening the folded section it is in, and never closes it', () => {
    const onFocused = vi.fn();
    render(
      <details data-testid="fold">
        <summary>Switched off (1)</summary>
        <ul><ListCard list={{ ...shopA, active: false }} selected={false} takeFocus onFocused={onFocused} onOpen={() => undefined} onChange={() => undefined} /></ul>
      </details>,
    );
    const fold = screen.getByTestId('fold') as HTMLDetailsElement;
    expect(fold.open).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Prices in Shop A list' }));
    expect(onFocused).toHaveBeenCalledTimes(1);
  });

  it('leaves the focus alone on a list that did not move', () => {
    render(<ul><ListCard list={wholesale} selected={false} onOpen={() => undefined} onChange={() => undefined} /></ul>);
    expect(document.activeElement).toBe(document.body);
  });

  it('puts the focus in the price when the form opens on a chosen item', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AddPriceForm today="2026-10-12" initial={blender} onSubmit={() => undefined} onCancel={() => undefined} />
      </QueryClientProvider>,
    );
    expect(document.activeElement).toBe(document.getElementById('price-amount'));
  });
});

describe('Add a price (issue #1610)', () => {
  const cable: Product = {
    id: 'p3', code: 'TST-0044', description: 'Test cable', unit: 'metre', unit_id: 'u-metre', sell_minor: 1_000, active: true,
    packs: [{ unit_id: 'u-roll', unit: 'roll', factor: '100.000', active: true, sell_minor: 90_000 }],
  } as Product;

  const phone = (on: boolean) => vi.stubGlobal('matchMedia', (query: string) => ({ matches: on && query.includes('max-width'), media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
  const shown: Element[] = [];
  beforeEach(() => {
    shown.length = 0;
    Element.prototype.scrollIntoView = function (this: Element) { shown.push(this); };
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    window.history.replaceState(null, '', '/');
  });

  it.each([[true, 1], [true, 3], [false, 1], [false, 3]])('brings the form into view with the focus in it (phone %s, %s lists)', async (small, n) => {
    phone(small);
    window.history.replaceState(null, '', '/?list=l1');
    const lists = [wholesale, shopA, { ...shopA, id: 'l3', name: 'Hotels' }].slice(0, n);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    client.setQueryData(['retail', 'price-lists'], lists);
    const price = { id: 'i1', product_id: 'p1', description: 'Test blender 2L', unit: 'piece', price_minor: 80_000, valid_from: '2026-10-12', status: 'current' };
    client.setQueryData(['retail', 'price-list-items', 'l1', '', false], { pages: [{ items: [price], next_cursor: '' }], pageParams: [''] });
    listProducts.mockResolvedValue([]);
    const me = { ...mockMe('admin'), module_capabilities: { retail: ['price_lists'] } };
    const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff'] }) });
    render(
      <RouterContextProvider router={router}>
        <QueryClientProvider client={client}>
          <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? '' }}><PriceLists /></StaffContext.Provider>
        </QueryClientProvider>
      </RouterContextProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Add a price' }));
    const form = screen.getByRole('region', { name: 'Add a price' });
    expect(shown).toEqual([form]);
    expect(form.className).toContain('price-form');
    expect(document.activeElement).toBe(document.getElementById(small ? 'price-item-search-open' : 'price-item-search'));
    expect(form.contains(document.activeElement)).toBe(true);
  });

  it('comes to rest under the bars at the top, not behind them', () => {
    expect(readFileSync('src/app/ui/retail.css', 'utf8')).toMatch(/\.price-form \{\s*scroll-margin-top: calc\(var\(--under-the-bars, 56px\)/);
  });

  it('names the unit chosen on the price and the quantity, with the retail price of that unit', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AddPriceForm today="2026-10-12" initial={cable} onSubmit={() => undefined} onCancel={() => undefined} />
      </QueryClientProvider>,
    );
    const form = screen.getByRole('region', { name: 'Add a price' });
    expect(screen.getByLabelText('Price for one metre')).toBeTruthy();
    expect(form.textContent).toContain('retail price UGX 1,000 per metre');
    fireEvent.change(screen.getByLabelText('Price for', { exact: true }), { target: { value: 'u-roll' } });
    expect(screen.getByLabelText('Price for one roll')).toBeTruthy();
    expect(screen.queryByLabelText('Price for one metre')).toBeNull();
    expect(screen.getByLabelText('From how many rolls (leave empty for any number)')).toBeTruthy();
    expect(form.textContent).toContain('retail price UGX 90,000 per roll');
  });
});

it('has one bar with both forms open: the new list has it, and the price takes it back when the new list is shut (issue #1506)', async () => {
  window.history.replaceState(null, '', '/?list=l1');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(['retail', 'price-lists'], [wholesale]);
  client.setQueryData(['retail', 'price-list-items', 'l1', '', false], { pages: [{ items: [], next_cursor: '' }], pageParams: [''] });
  listProducts.mockResolvedValue([blender]);
  const me = { ...mockMe('admin'), module_capabilities: { retail: ['price_lists'] } };
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff'] }) });
  render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={client}>
        <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? '' }}><PriceLists /></StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
  const bars = () => [...document.querySelectorAll('.action-bar')].map((b) => b.textContent);
  const name = () => screen.getByLabelText('Name', { exact: true });
  // From a new list named like an item, the form for its price is open on that item.
  fireEvent.click(screen.getByRole('button', { name: 'Add a price list' }));
  fireEvent.change(name(), { target: { value: 'Test blender 2L' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add price list' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Add a price to Wholesale' }));
  expect(await screen.findByLabelText('Price for one piece')).toBeTruthy();
  expect(bars()).toEqual(['CancelSave price']);
  fireEvent.click(screen.getByRole('button', { name: 'Add a price list' }));
  expect(bars()).toEqual(['Add price list']);
  expect(document.querySelectorAll('.rt-primary')).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Save price' }).className).not.toContain('rt-primary');
  fireEvent.click(screen.getAllByRole('button', { name: 'Cancel' }).find((b) => !b.closest('section[aria-label="Add a price"]')) as HTMLElement);
  expect(bars()).toEqual(['CancelSave price']);
  window.history.replaceState(null, '', '/');
});

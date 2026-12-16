// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import type { PriceToCheck, Purchase } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';

// Prices to check (issue #1145, ADR-171, FR-RET-122): after stock came in at a higher buying price, the done screen shows one
// tinted note with the count and Check prices; the page lists each item with its suggested price, all ticked, and Update prices
// sends each chosen one through the item's own audited price change (POST /retail/products/{id}/prices) under its version.
// Every name and amount is fabricated.

vi.setConfig({ testTimeout: 20000 });

const pricesToCheck = vi.fn();
const editPrices = vi.fn();
let search: Record<string, string> = {};

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return {
    ...real,
    Link: ({ children, to, search: s, className }: { children: unknown; to: string; search?: Record<string, string>; className?: string }) => (
      <a href={s ? `${to}?${new URLSearchParams(s).toString()}` : to} className={className}>{children as never}</a>
    ),
    useRouterState: ({ select }: { select: (s: { location: { search: Record<string, string> } }) => unknown }) => select({ location: { search } }),
  };
});

vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return { ...real, retail: { ...real.retail, pricesToCheck: (...a: unknown[]) => pricesToCheck(...a), editPrices: (...a: unknown[]) => editPrices(...a) } };
});

const { CHANGE_REASON, PriceCheckAlert, PricesToCheckList, PricesToCheckNote, PricesToCheckPage, checkWords, notChangedWords, rowWords } = await import('./prices-to-check');
const { RestockSaved } = await import('./restock');

afterEach(() => {
  cleanup();
  pricesToCheck.mockReset();
  editPrices.mockReset();
  search = {};
});

const admin = mockMe('admin');
const seller = mockMe('sales');

const rice: PriceToCheck = {
  product_id: '00000000-0000-4000-8000-0000000c0001', code: 'TST-0001', description: 'Test rice', unit: 'kg', sell_minor: 6_000, cost_minor: 6_000,
  lowest_price_minor: 6_001, reason: 'below_cost', suggested_sell_minor: 7_500, currency: 'UGX', version: 3,
};
const soap: PriceToCheck = {
  product_id: '00000000-0000-4000-8000-0000000c0002', code: 'TST-0002', description: 'Test soap', unit: 'bar', sell_minor: 6_500,
  reason: 'below_minimum_profit', suggested_sell_minor: 7_000, currency: 'UGX', version: 1,
};

function show(ui: ReactElement, me: Me = admin) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? '' } as never}>{ui}</StaffContext.Provider>
    </QueryClientProvider>,
  );
}

describe('the words', () => {
  it('counts the items in one plain line', () => {
    expect(checkWords(1)).toBe('1 item now sells below its cost or minimum profit.');
    expect(checkWords(3)).toBe('3 items now sell below their cost or minimum profit.');
  });

  it('says the price now and why, and the cost only to whoever may see it', () => {
    expect(rowWords(rice, true)).toBe('Now UGX 6,000, below its cost. Cost UGX 6,000.');
    expect(rowWords(rice, false)).toBe('Now UGX 6,000, below its cost.');
    expect(rowWords(soap, true)).toBe('Now UGX 6,500, under the minimum profit.');
  });

  it('names the items whose price was not changed', () => {
    expect(notChangedWords(['Test rice'])).toBe('The price of Test rice was not changed. It changed while you were looking, so check it again.');
    expect(notChangedWords(['Test rice', 'Test soap'])).toMatch(/^2 prices were not changed: Test rice, Test soap\./);
  });
});

describe('the note on a done screen', () => {
  it('is one tinted note with the count and one button to the list of these items', () => {
    show(<PriceCheckAlert count={2} productIds={['a', 'b']} />);
    const note = screen.getByRole('note');
    expect(note.className).toContain('alert-warning');
    expect(note.textContent).toContain('2 items now sell below their cost or minimum profit.');
    expect(within(note).getByRole('link', { name: 'Check prices' }).getAttribute('href')).toBe('/staff/retail/prices-to-check?items=a%2Cb');
  });

  it('asks only about the delivery items, and says nothing when none is too low', async () => {
    pricesToCheck.mockResolvedValue([]);
    show(<PricesToCheckNote productIds={[rice.product_id ?? '']} />);
    await waitFor(() => expect(pricesToCheck).toHaveBeenCalledWith([rice.product_id]));
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('is never asked for by a person who may not change prices', () => {
    show(<PricesToCheckNote productIds={[rice.product_id ?? '']} />, seller);
    expect(pricesToCheck).not.toHaveBeenCalled();
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('shows on Buy stock once the purchase is saved', async () => {
    pricesToCheck.mockResolvedValue([rice]);
    const purchase = { id: 'pu1', purchase_no: 'PU-000001', purchased_on: '2026-12-16', total_minor: 60_000, lines: [{ id: 'l1', product_id: rice.product_id, description: 'Test rice', qty_by_branch: [] }] } as Purchase;
    show(<RestockSaved purchase={purchase} context={{ supplierName: 'Test Supplier', before: {} }} />);
    expect((await screen.findByRole('note')).textContent).toContain('1 item now sells below its cost or minimum profit.');
    expect(pricesToCheck).toHaveBeenCalledWith([rice.product_id]);
  });
});

describe('the list', () => {
  it('ticks every item, shows the new price, and sends only the ticked ones', () => {
    const onUpdate = vi.fn();
    show(<PricesToCheckList rows={[rice, soap]} showCost busy={false} onUpdate={onUpdate} />);
    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(boxes.map((b) => b.checked)).toEqual([true, true]);
    expect(screen.getByRole('checkbox', { name: /Test rice/ }).closest('label')?.textContent).toContain('New price UGX 7,500');
    fireEvent.click(screen.getByRole('checkbox', { name: /Test soap/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Update 1 price' }));
    expect(onUpdate).toHaveBeenCalledWith([rice]);
  });

  it('says to tick one when none is ticked, and sends nothing', () => {
    const onUpdate = vi.fn();
    show(<PricesToCheckList rows={[rice]} showCost={false} busy={false} onUpdate={onUpdate} />);
    fireEvent.click(screen.getByRole('checkbox', { name: /Test rice/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Update 0 prices' }));
    expect(onUpdate).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('Tick at least one item to change its price.');
  });
});

describe('the page', () => {
  it('changes each chosen price through the item price change, under its version, with the reason', async () => {
    pricesToCheck.mockResolvedValueOnce([rice, soap]).mockResolvedValue([]);
    editPrices.mockResolvedValue({});
    show(<PricesToCheckPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Update 2 prices' }));
    await waitFor(() => expect(editPrices).toHaveBeenCalledTimes(2));
    expect(editPrices).toHaveBeenNthCalledWith(1, rice.product_id, 3, { sell_minor: 7_500, reason: CHANGE_REASON });
    expect(editPrices).toHaveBeenNthCalledWith(2, soap.product_id, 1, { sell_minor: 7_000, reason: CHANGE_REASON });
    expect(await screen.findByText('No prices to check. Every item sells above its cost and minimum profit.')).toBeTruthy();
  });

  it('keeps the others when one item changed meanwhile, and names it', async () => {
    pricesToCheck.mockResolvedValueOnce([rice, soap]).mockResolvedValue([{ ...soap, version: 2 }]);
    editPrices.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('changed'));
    show(<PricesToCheckPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Update 2 prices' }));
    expect((await screen.findByRole('alert')).textContent).toBe('The price of Test soap was not changed. It changed while you were looking, so check it again.');
    expect(await screen.findByRole('button', { name: 'Update 1 price' })).toBeTruthy();
  });

  it('shows the delivery items only when opened from a done screen, with the way to every item', async () => {
    search = { items: `${rice.product_id},${soap.product_id}` };
    pricesToCheck.mockResolvedValue([rice]);
    show(<PricesToCheckPage />);
    await screen.findByRole('button', { name: 'Update 1 price' });
    expect(pricesToCheck).toHaveBeenCalledWith([rice.product_id, soap.product_id].sort());
    expect(screen.getByRole('link', { name: /Show every item to check/ }).getAttribute('href')).toBe('/staff/retail/prices-to-check');
  });

  it('is not open to a person who may not change prices', () => {
    show(<PricesToCheckPage />, seller);
    expect(screen.getByText(/You do not have access/)).toBeTruthy();
    expect(pricesToCheck).not.toHaveBeenCalled();
  });
});

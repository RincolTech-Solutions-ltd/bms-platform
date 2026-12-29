// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import type { PriceToCheck, Purchase } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';

// Prices to check (issue #1145, ADR-171, FR-RET-122): after stock came in at a higher buying price, the done screen shows one
// tinted note with how many items that delivery made too cheap and Check prices; the page lists each item with its suggested
// price, all ticked, and Update prices sends each chosen one through the item's own audited price change (POST
// /retail/products/{id}/prices) under its version, with a key of its own. Only for a holder of both retail.price.edit and
// retail.profit.read (ADR-171 decision 3).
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
const { DoneToast } = await import('./toast');
const { ToPricesToCheck } = await import('./margins');
const { RetailError } = await import('../../../api/retail');
const { retailMessage } = await import('../../../api/retail-errors');

afterEach(() => {
  cleanup();
  pricesToCheck.mockReset();
  editPrices.mockReset();
  search = {};
});

const admin = mockMe('admin');
const seller = mockMe('sales');
/** A price editor who may not see profit: the list is cost figures, so neither the note nor the page. */
const pricesOnly: Me = { ...admin, permissions: (admin.permissions ?? []).filter((p) => p !== 'retail.profit.read') };

const DELIVERY = '00000000-0000-4000-8000-0000000d0001';

const rice: PriceToCheck = {
  product_id: '00000000-0000-4000-8000-0000000c0001', code: 'TST-0001', description: 'Test rice', unit: 'kg', sell_minor: 5_500, cost_minor: 6_000,
  lowest_price_minor: 6_001, reason: 'below_cost', suggested_sell_minor: 7_500, currency: 'UGX', version: 3,
};
const soap: PriceToCheck = {
  product_id: '00000000-0000-4000-8000-0000000c0002', code: 'TST-0002', description: 'Test soap', unit: 'bar', sell_minor: 6_500, cost_minor: 5_000,
  lowest_price_minor: 7_000, reason: 'below_minimum_profit', suggested_sell_minor: 7_000, currency: 'UGX', version: 1,
};
const salt: PriceToCheck = {
  product_id: '00000000-0000-4000-8000-0000000c0003', code: 'TST-0003', description: 'Test salt', unit: 'kg', sell_minor: 2_000, cost_minor: 2_000,
  lowest_price_minor: 2_001, reason: 'below_cost', suggested_sell_minor: 2_500, currency: 'UGX', version: 1,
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

  it('says why an item is listed, its amounts being figures of their own (issue #1409)', () => {
    expect(rowWords(rice)).toBe('Sold below its cost');
    expect(rowWords(salt)).toBe('Sold at its cost');
    expect(rowWords(soap)).toBe('Under the minimum profit');
  });

  it('names the items whose price was not changed', () => {
    expect(notChangedWords(['Test rice'])).toBe('The price of Test rice was not changed. It changed while you were looking, so check it again.');
    expect(notChangedWords(['Test rice', 'Test soap'])).toMatch(/^2 prices were not changed: Test rice, Test soap\./);
  });
});

describe('the note on a done screen', () => {
  it('is one tinted note with the count and one button to the items of this delivery', () => {
    show(<PriceCheckAlert count={2} deliveryId={DELIVERY} />);
    const note = screen.getByRole('note');
    expect(note.className).toContain('alert-warning');
    expect(note.textContent).toContain('2 items now sell below their cost or minimum profit.');
    expect(within(note).getByRole('link', { name: 'Check prices' }).getAttribute('href')).toBe(`/staff/retail/prices-to-check?delivery=${DELIVERY}`);
  });

  it('asks only about what the delivery made dearer, and says nothing when nothing is too low', async () => {
    pricesToCheck.mockResolvedValue([]);
    show(<PricesToCheckNote deliveryId={DELIVERY} />);
    await waitFor(() => expect(pricesToCheck).toHaveBeenCalledWith(DELIVERY));
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('is never asked for by a person who may not change prices or may not see profit', () => {
    show(<PricesToCheckNote deliveryId={DELIVERY} />, seller);
    cleanup();
    show(<PricesToCheckNote deliveryId={DELIVERY} />, pricesOnly);
    expect(pricesToCheck).not.toHaveBeenCalled();
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('shows on Buy stock once the purchase is saved', async () => {
    pricesToCheck.mockResolvedValue([rice]);
    const purchase = { id: DELIVERY, purchase_no: 'PU-000001', purchased_on: '2026-12-16', total_minor: 60_000, lines: [{ id: 'l1', product_id: rice.product_id, description: 'Test rice', qty_by_branch: [] }] } as Purchase;
    show(<RestockSaved purchase={purchase} context={{ supplierName: 'Test Supplier', before: {} }} />);
    expect((await screen.findByRole('note')).textContent).toContain('1 item now sells below its cost or minimum profit.');
    expect(pricesToCheck).toHaveBeenCalledWith(DELIVERY);
  });
});

describe('the list', () => {
  it('ticks every item, shows the new price, and sends only the ticked ones', () => {
    const onUpdate = vi.fn();
    show(<PricesToCheckList rows={[rice, soap]} busy={false} onUpdate={onUpdate} />);
    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(boxes.map((b) => b.checked)).toEqual([true, true]);
    expect(screen.getByRole('checkbox', { name: /Test rice/ }).closest('label')?.textContent).toContain('Now UGX 5,500 New price UGX 7,500 Buying price UGX 6,000');
    fireEvent.click(screen.getByRole('checkbox', { name: /Test soap/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Update 1 price' }));
    expect(onUpdate).toHaveBeenCalledWith([rice]);
  });

  it('says pack prices are not checked yet', () => {
    show(<PricesToCheckList rows={[rice]} busy={false} onUpdate={vi.fn()} />);
    expect(screen.getByText(/Pack prices are not checked yet\./)).toBeTruthy();
  });

  it('says to tick one when none is ticked, and sends nothing', () => {
    const onUpdate = vi.fn();
    show(<PricesToCheckList rows={[rice]} busy={false} onUpdate={onUpdate} />);
    fireEvent.click(screen.getByRole('checkbox', { name: /Test rice/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Update 0 prices' }));
    expect(onUpdate).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('Tick at least one item to change its price.');
  });
});

describe('the page', () => {
  it('changes each chosen price through the item price change, under its version, with the reason and a key of its own', async () => {
    pricesToCheck.mockResolvedValueOnce([rice, soap]).mockResolvedValue([]);
    editPrices.mockResolvedValue({});
    show(<PricesToCheckPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Update 2 prices' }));
    await waitFor(() => expect(editPrices).toHaveBeenCalledTimes(2));
    expect(editPrices).toHaveBeenNthCalledWith(1, rice.product_id, 3, { sell_minor: 7_500, reason: CHANGE_REASON }, expect.any(String));
    expect(editPrices).toHaveBeenNthCalledWith(2, soap.product_id, 1, { sell_minor: 7_000, reason: CHANGE_REASON }, expect.any(String));
    const keys = editPrices.mock.calls.map((c) => c[3] as string);
    expect(new Set(keys).size).toBe(2);
    expect(await screen.findByText('No prices to check. Every item sells above its cost and minimum profit.')).toBeTruthy();
  });

  it('sends new keys on a second press', async () => {
    pricesToCheck.mockResolvedValue([rice]);
    editPrices.mockRejectedValue(new RetailError('Something went wrong. Try again.', 503));
    show(<PricesToCheckPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Update 1 price' }));
    await waitFor(() => expect(editPrices).toHaveBeenCalledTimes(1));
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'Update 1 price' }));
    await waitFor(() => expect(editPrices).toHaveBeenCalledTimes(2));
    expect(editPrices.mock.calls[0]?.[3]).not.toBe(editPrices.mock.calls[1]?.[3]);
  });

  it('keeps the others when one item changed meanwhile (409), and names it', async () => {
    pricesToCheck.mockResolvedValueOnce([rice, soap]).mockResolvedValue([{ ...soap, version: 2 }]);
    editPrices.mockResolvedValueOnce({}).mockRejectedValueOnce(new RetailError('The item was changed by someone else.', 409, 'version_conflict'));
    show(<PricesToCheckPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Update 2 prices' }));
    expect((await screen.findByRole('alert')).textContent).toBe('The price of Test soap was not changed. It changed while you were looking, so check it again.');
    expect(await screen.findByRole('button', { name: 'Update 1 price' })).toBeTruthy();
  });

  // Issue #1735: a server busy with other work is a 409 too. Nothing changed, so the person is told to try again and not to look again.
  it.each(['transaction_conflict', 'lock_timeout', 'idempotency_in_progress'])('never says that the item changed when the server answers %s', async (code) => {
    pricesToCheck.mockResolvedValue([rice]);
    const words = retailMessage({ code, detail: 'This is being changed at this moment. Try again in a moment.' }, 409);
    editPrices.mockRejectedValue(new RetailError(words, 409, code));
    show(<PricesToCheckPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Update 1 price' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(`Test rice: ${words}`);
    expect(alert.textContent).toMatch(/try(ing)? again/i);
    expect(screen.getByRole('button', { name: 'Update 1 price' })).toBeTruthy();
  });

  it('shows the server own words for any other refusal', async () => {
    pricesToCheck.mockResolvedValue([rice]);
    editPrices.mockRejectedValue(new RetailError('A price can be at most UGX 10,000,000,000,000.', 422));
    show(<PricesToCheckPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Update 1 price' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Test rice: A price can be at most UGX 10,000,000,000,000.');
    expect(alert.textContent).not.toContain('changed while you were looking');
  });

  it('tells each price that was refused after the page was left (#1568)', async () => {
    pricesToCheck.mockResolvedValue([rice, soap]);
    let refuse: (e: unknown) => void = () => undefined;
    editPrices.mockImplementationOnce(() => new Promise((_, no) => { refuse = no; })).mockResolvedValue({});
    const { unmount } = show(<PricesToCheckPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Update 2 prices' }));
    await waitFor(() => expect(editPrices).toHaveBeenCalledTimes(1));
    unmount();
    show(<DoneToast />);
    await act(async () => refuse(new RetailError('That price is not allowed.', 422, 'price_rule')));
    await waitFor(() => expect(document.querySelector('.toast-late')?.textContent).toContain('The new price of Test rice was not saved. That price is not allowed.'));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(document.querySelector('.toast-late')).toBeNull();
  });

  it('shows only what the delivery made dearer when opened from a done screen, with the way to every item under the list', async () => {
    search = { delivery: DELIVERY };
    pricesToCheck.mockResolvedValue([rice]);
    show(<PricesToCheckPage />);
    const update = await screen.findByRole('button', { name: 'Update 1 price' });
    expect(pricesToCheck).toHaveBeenCalledWith(DELIVERY);
    const every = screen.getByRole('link', { name: /Show every item to check/ });
    expect(every.getAttribute('href')).toBe('/staff/retail/prices-to-check');
    // ADR-169: nothing above the list; the link row comes after it.
    const list = screen.getByRole('list', { name: 'Items and their new prices' });
    expect(list.compareDocumentPosition(every) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(update).toBeTruthy();
  });

  it('asks for every item when opened from search', async () => {
    pricesToCheck.mockResolvedValue([rice]);
    show(<PricesToCheckPage />);
    await screen.findByRole('button', { name: 'Update 1 price' });
    expect(pricesToCheck).toHaveBeenCalledWith(undefined);
    expect(screen.queryByRole('link', { name: /Show every item to check/ })).toBeNull();
  });

  it('is not open to a person who may not change prices, nor to one who may not see profit', () => {
    show(<PricesToCheckPage />, seller);
    expect(screen.getByText(/You do not have access/)).toBeTruthy();
    cleanup();
    show(<PricesToCheckPage />, pricesOnly);
    expect(screen.getByText(/You do not have access/)).toBeTruthy();
    expect(pricesToCheck).not.toHaveBeenCalled();
  });
});

// Issue #1145 (review of #1156): Prices to check has no menu row, so it is a step of Margins, which both its permissions open.
describe('the way in from Margins', () => {
  const costOnly: Me = { ...admin, permissions: (admin.permissions ?? []).filter((p) => p !== 'retail.price.edit') };

  it('is a link row to every item to check for a holder of both permissions', () => {
    show(<ToPricesToCheck />);
    expect(screen.getByRole('link', { name: /Prices to check/ }).getAttribute('href')).toBe('/staff/retail/prices-to-check');
  });

  it('is not shown to someone who reads margins but may not change prices, nor to a seller', () => {
    show(<ToPricesToCheck />, costOnly);
    expect(screen.queryByRole('link', { name: /Prices to check/ })).toBeNull();
    cleanup();
    show(<ToPricesToCheck />, seller);
    expect(screen.queryByRole('link', { name: /Prices to check/ })).toBeNull();
  });
});

// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { retail, type PriceResolution, type ResolveRequest } from '../../../api/retail';
import { createMockRetail, mockMe } from '../../../api/retail-mock';
import { pickItem } from '../../../test-utils/item-picker';
import { StaffContext } from '../context';
import { PRICE_FLOOR_DELAY_MS, floorCheckLine, floorWords, useFloorChecks } from './price-floor-state';
import { SaleForm } from './sale';

// The minimum profit floor on the Sell screen (issue #1022, ADR-020 decision 5 as amended): the live check, debounced,
// shows the red field error under the Selling price box, blocks Record sale for a seller without retail.price.below_cost,
// and asks a holder of it for one more confirm before it goes ahead. The mock's checkPriceFloor (retail-pricing-mock.ts)
// carries the same rule as the server: empty bands keep "strictly above cost". Issue #1064: under a band the words never
// say "above the buying price"; the lowest price allowed is named only when the server sends it (a caller who may read
// cost), otherwise only that the price is below the owner's minimum profit. Fabricated names and amounts.

vi.setConfig({ testTimeout: 20000 });

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
});

const BRANCH = '00000000-0000-4000-8000-0000000000a1';
/** LED bulb 9W screw: cost 3,500, sell 6,000 (PRODUCTS in retail-mock.ts). */
const LAMP = 'LED bulb 9W screw';

beforeEach(() => {
  Object.assign(retail, createMockRetail());
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
});

async function seedBands(bands: { from_cost_minor: number; min_profit_minor: number }[]) {
  const read = await retail.profitBands();
  await retail.changeProfitBands(read.version ?? 0, { bands });
}

function open(me: ReturnType<typeof mockMe>, node: ReactElement = <SaleForm branchId={BRANCH} />) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch: BRANCH }}>{node}</StaffContext.Provider>
    </QueryClientProvider>,
  );
}

const price = () => screen.getByLabelText('Selling price') as HTMLInputElement;
const recordSale = () => screen.getByRole('button', { name: /Record sale/ }) as HTMLButtonElement;
const FLOOR_MESSAGE = 'The selling price is too low. It must be above the buying price.';
const BAND_MESSAGE = 'The selling price is below the minimum profit set by the owner.';

describe('the minimum profit floor on Sell (issue #1022)', () => {
  it('shows the message under the price and blocks Record sale for a seller without the permission', async () => {
    await seedBands([{ from_cost_minor: 0, min_profit_minor: 1000 }]);
    open(mockMe('sales'));
    await pickItem(LAMP);
    // Cost 3,500 plus the band's minimum profit 1,000 is a floor of 4,500; 4,000 is below it.
    fireEvent.change(price(), { target: { value: '4000' } });
    await waitFor(() => expect(screen.getByTestId('price-floor-0').textContent).toBe(BAND_MESSAGE), { timeout: 2000 });
    expect(screen.getByTestId('price-floor-0').textContent).not.toContain('buying price');
    expect(recordSale().getAttribute('data-not-ready')).toBe('true');
  });

  it('names the lowest price allowed when the server sends it, as it does to the owner (issue #1064)', async () => {
    vi.spyOn(retail, 'checkPriceFloor').mockResolvedValue({ ok: false, rule: 'minimum_profit', lowest_price_minor: 4500 });
    open(mockMe('admin'));
    await pickItem(LAMP);
    fireEvent.change(price(), { target: { value: '4000' } });
    await waitFor(
      () => expect(screen.getByTestId('price-floor-0').textContent).toBe('The selling price is too low. The lowest price allowed is UGX 4,500.'),
      { timeout: 2000 },
    );
  });

  it('an empty table keeps today\'s rule: equal to cost is refused, one above it is not', async () => {
    open(mockMe('sales'));
    await pickItem(LAMP);
    fireEvent.change(price(), { target: { value: '3500' } });
    await waitFor(() => expect(screen.getByTestId('price-floor-0').textContent).toBe(FLOOR_MESSAGE), { timeout: 2000 });
    fireEvent.change(price(), { target: { value: '3501' } });
    await waitFor(() => expect(screen.queryByTestId('price-floor-0')).toBeNull());
  });

  it('a holder of retail.price.below_cost sees the same message but confirms once more before it is sent', async () => {
    await seedBands([{ from_cost_minor: 0, min_profit_minor: 1000 }]);
    const admin = mockMe('admin');
    const belowCostHolder = {
      ...admin,
      permissions: [...(admin.permissions ?? []), 'retail.price.below_cost'],
      permission_scopes: { ...admin.permission_scopes, 'retail.price.below_cost': { all_branches: true, branch_ids: [] } },
    };
    const createSale = vi.spyOn(retail, 'createSale');
    open(belowCostHolder);
    await pickItem(LAMP);
    fireEvent.change(price(), { target: { value: '4000' } });
    await waitFor(() => expect(screen.getByTestId('price-floor-0')).toBeTruthy(), { timeout: 2000 });
    expect(recordSale().getAttribute('data-not-ready')).not.toBe('true');
    fireEvent.click(recordSale());
    expect(createSale).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId('confirm-below-floor')).toBeTruthy());
    expect(screen.getByTestId('confirm-below-floor').textContent).toContain(BAND_MESSAGE);
    fireEvent.click(screen.getByRole('button', { name: 'Sell below the minimum profit anyway' }));
    await waitFor(() => expect(createSale).toHaveBeenCalled());
  });

  it('a set on the item\'s category wins over the general bands (issue #1064)', async () => {
    const read = await retail.profitBands();
    // General 1,000 would floor the lamp (cost 3,500) at 4,500; its category's set asks only 200, a floor of 3,700.
    await retail.changeProfitBands(read.version ?? 0, {
      bands: [{ from_cost_minor: 0, min_profit_minor: 1000 }],
      sets: [{ name: 'Bulbs', bands: [{ from_cost_minor: 0, min_profit_minor: 200 }], category_ids: ['00000000-0000-4000-8000-0000000c0002'], price_list_ids: [] }],
    });
    open(mockMe('sales'));
    await pickItem(LAMP);
    fireEvent.change(price(), { target: { value: '3699' } });
    await waitFor(() => expect(screen.getByTestId('price-floor-0').textContent).toBe(BAND_MESSAGE), { timeout: 2000 });
    fireEvent.change(price(), { target: { value: '4000' } });
    await waitFor(() => expect(screen.queryByTestId('price-floor-0')).toBeNull(), { timeout: 2000 });
  });
});

describe('a line priced from a price list with no set of its own (issue #1787)', () => {
  it('is held to the price in the list, named to a seller, and not to the minimum profit', async () => {
    await seedBands([{ from_cost_minor: 0, min_profit_minor: 1000 }]);
    await retail.changeCapabilities({ price_lists: true }, (await retail.capabilities()).version);
    const list = await retail.openWholesaleList();
    const [lamp] = await retail.listProducts({ query: LAMP });
    // Under the 4,500 of the minimum profit, which does not count here.
    await retail.addPriceListItem(list.id ?? '', { product_id: lamp?.id ?? '', unit_id: lamp?.unit_id ?? '', price_minor: 4000, min_qty: '0' });
    const ask = (minor: number) => retail.checkPriceFloor({ branch_id: BRANCH, product_id: lamp?.id ?? '', qty: '1', price_minor: minor, price_list_id: list.id });
    expect((await ask(4000)).ok).toBe(true);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useFloorChecks(BRANCH, [floorCheckLine(lamp?.id, undefined, '1', 3999, list.id)], true), { wrapper });
    await waitFor(() => expect(result.current.ok).toEqual([false]), { timeout: 2000 });
    expect(result.current.words).toEqual(['The selling price is too low. The lowest price in this price list is UGX 4,000.']);
    expect(result.current.confirm).toBe('Sell below the price in the list anyway');
  });

  it('holds a price typed without the list to the lowest one the lists have, and never above the item\'s own', async () => {
    await retail.changeCapabilities({ price_lists: true }, (await retail.capabilities()).version);
    const list = await retail.openWholesaleList();
    const [lamp] = await retail.listProducts({ query: LAMP });
    const listed = (minor: number) => retail.addPriceListItem(list.id ?? '', { product_id: lamp?.id ?? '', unit_id: lamp?.unit_id ?? '', price_minor: minor, min_qty: minor === 5000 ? '0' : '10' });
    await listed(5000);
    await listed(6500);
    const ask = (minor: number, qty = '1') => retail.checkPriceFloor({ branch_id: BRANCH, product_id: lamp?.id ?? '', qty, price_minor: minor });
    expect(await ask(4999)).toEqual({ ok: false, rule: 'owner_price', lowest_price_minor: 5000 });
    expect((await ask(5000)).ok).toBe(true);
    // From 10 on the list asks 6,500, over the item's own 6,000, which always sells.
    expect(await ask(5999, '10')).toEqual({ ok: false, rule: 'owner_price', lowest_price_minor: 6000 });
    expect((await ask(6000, '10')).ok).toBe(true);
    expect(floorWords({ rule: 'owner_price', lowest_price_minor: 5000 })).toBe('The selling price is too low. The lowest price allowed is UGX 5,000.');
    expect(floorWords({ rule: 'owner_price' })).toBe('The selling price is below the lowest price the owner allows.');
  });

  it('says only that the price is too low for a rule this version does not know (issue #1789)', async () => {
    const later = 'a_rule_of_a_later_version' as 'above_cost';
    expect(floorWords({ rule: later })).toBe('The selling price is too low.');
    expect(floorWords({ rule: later, lowest_price_minor: 3500 })).toBe('The selling price is too low. The lowest price allowed is UGX 3,500.');
    vi.spyOn(retail, 'checkPriceFloor').mockResolvedValue({ ok: false, rule: later });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useFloorChecks(BRANCH, [floorCheckLine('p1', undefined, '1', 100)], true), { wrapper });
    await waitFor(() => expect(result.current.ok).toEqual([false]), { timeout: 2000 });
    expect(result.current.words).toEqual(['The selling price is too low.']);
    expect(result.current.confirm).toBe('Sell at this price anyway');
  });

  it('is held to the buying price for whoever may go below the list, in those words', () => {
    expect(floorWords({ rule: 'at_cost', lowest_price_minor: 3500 })).toBe('The selling price is too low. The lowest price allowed is UGX 3,500.');
    expect(floorWords({ rule: 'at_cost' })).toBe('The selling price is below the buying price.');
  });
});

describe('the live check waits for a re-price (issue #1073)', () => {
  it('asks nothing and says it is still checking while the lines are being priced, then asks once with the list', async () => {
    const check = vi.spyOn(retail, 'checkPriceFloor').mockResolvedValue({ ok: true, rule: 'minimum_profit' });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result, rerender } = renderHook(
      ({ listId, hold }: { listId?: string; hold: boolean }) => useFloorChecks(BRANCH, [floorCheckLine('p1', undefined, '1', 5100, listId, { customer_id: 'c1' })], true, hold),
      { wrapper, initialProps: { listId: undefined as string | undefined, hold: true } },
    );
    // Well past the debounce: still nothing asked, and a below_cost holder reads "still checking", never a stale yes.
    await new Promise((r) => setTimeout(r, 500));
    expect(check).not.toHaveBeenCalled();
    expect(result.current.checking).toBe(true);
    expect(result.current.ok).toEqual([null]);
    // The re-price lands with the line's list: one question, carrying the list and the buyer.
    rerender({ listId: 'wholesale', hold: false });
    await waitFor(() => expect(result.current.ok).toEqual([true]), { timeout: 2000 });
    expect(check).toHaveBeenCalledTimes(1);
    expect(check.mock.calls[0]?.[0]).toMatchObject({ product_id: 'p1', price_list_id: 'wholesale', customer_id: 'c1' });
  });
});

describe('Sell holds the live check while the lines are re-priced (#1087 review)', () => {
  it('sends no floor check without the line\'s price list while the re-price is in flight, then one with it', async () => {
    const check = vi.spyOn(retail, 'checkPriceFloor').mockResolvedValue({ ok: true, rule: 'minimum_profit' });
    let land: (r: PriceResolution) => void = () => undefined;
    const asks: ResolveRequest[] = [];
    vi.spyOn(retail, 'resolvePrices').mockImplementation((body) => {
      asks.push(body);
      return new Promise((done) => { land = done; });
    });
    open({ ...mockMe('sales'), module_capabilities: { retail: ['price_lists'] } });
    await pickItem(LAMP);
    await waitFor(() => expect(asks.length).toBeGreaterThan(0), { timeout: 2000 });
    // Well past the floor check's debounce, the re-price still out: nothing asked, so nothing asked without the list.
    await new Promise((r) => setTimeout(r, 4 * PRICE_FLOOR_DELAY_MS));
    expect(check).not.toHaveBeenCalled();
    const line = asks.at(-1)?.lines[0];
    land({ price_list_id: 'test-list', price_list: 'Test wholesale', origin: 'customer', lines: [{ product_id: line?.product_id ?? '', qty: '1.000', unit_price_minor: 6000, line_total_minor: 6000, price_source: 'list', price_list_id: 'test-list' }] });
    await waitFor(() => expect(check).toHaveBeenCalled(), { timeout: 2000 });
    expect(check.mock.calls.every(([body]) => body.price_list_id === 'test-list'), JSON.stringify(check.mock.calls)).toBe(true);
  });
});

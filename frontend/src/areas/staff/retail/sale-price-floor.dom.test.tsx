// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { retail } from '../../../api/retail';
import { createMockRetail, mockMe } from '../../../api/retail-mock';
import { pickItem } from '../../../test-utils/item-picker';
import { StaffContext } from '../context';
import { SaleForm } from './sale';

// The minimum profit floor on the Sell screen (issue #1022, ADR-020 decision 5 as amended): the live check, debounced,
// shows the red field error under the Selling price box, blocks Record sale for a seller without retail.price.below_cost,
// and asks a holder of it for one more confirm before it goes ahead. The mock's checkPriceFloor (retail-pricing-mock.ts)
// carries the same rule as the server: empty bands keep "strictly above cost". Fabricated names and amounts.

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

describe('the minimum profit floor on Sell (issue #1022)', () => {
  it('shows the message under the price and blocks Record sale for a seller without the permission', async () => {
    await seedBands([{ from_cost_minor: 0, min_profit_minor: 1000 }]);
    open(mockMe('sales'));
    await pickItem(LAMP);
    // Cost 3,500 plus the band's minimum profit 1,000 is a floor of 4,500; 4,000 is below it.
    fireEvent.change(price(), { target: { value: '4000' } });
    await waitFor(() => expect(screen.getByTestId('price-floor-0').textContent).toBe(FLOOR_MESSAGE), { timeout: 2000 });
    expect(recordSale().getAttribute('data-not-ready')).toBe('true');
  });

  it('an empty table keeps today\'s rule: equal to cost is refused, one above it is not', async () => {
    open(mockMe('sales'));
    await pickItem(LAMP);
    fireEvent.change(price(), { target: { value: '3500' } });
    await waitFor(() => expect(screen.getByTestId('price-floor-0')).toBeTruthy(), { timeout: 2000 });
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
    fireEvent.click(screen.getByRole('button', { name: 'Sell below the buying price anyway' }));
    await waitFor(() => expect(createSale).toHaveBeenCalled());
  });
});

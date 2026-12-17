// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Product, Sale } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';
import { PICKER_LABEL, pickItem } from '../../../test-utils/item-picker';

// Issue #1153 (ADR-181, amending ADR-122 decision 7): Sell opens on the item search, never on the location question. The question
// is asked once, as a small line under a sale just saved, with the same plain reason; Allow asks the browser at once and the next
// sale carries the phone's position; No thanks is never asked again and the sale is never held. Fabricated items and amounts.

vi.setConfig({ testTimeout: 20000 });

const createSale = vi.fn();
const bulb: Product = { id: 'p1', code: 'P003', description: 'Test Bulb 9W', unit: 'piece', sell_minor: 6000, active: true, qty: '12.000' };

vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return {
    ...real,
    retail: {
      listProducts: () => Promise.resolve([bulb]),
      listCustomers: () => Promise.resolve([]),
      createSale: (...a: unknown[]) => createSale(...a),
    },
  };
});

const { RecordSale } = await import('./sale');
const { ASK_REASON } = await import('./entry-location');

const me = mockMe('sales');
const branch = me.branches?.[0]?.id ?? '';
const sold: Sale = { id: 's1', branch_id: branch, sale_date: '2026-12-17', payment_method: 'cash', status: 'completed', total_minor: 6000, paid_minor: 6000, balance_minor: 0, lines: [{ product_id: 'p1', description: 'Test Bulb 9W', qty: '1.000', unit_price_minor: 6000, line_total_minor: 6000 }] };

let getCurrentPosition: ReturnType<typeof vi.fn>;

function open() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch, chooseBranch: () => undefined }}>
        <RecordSale />
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
}

const saveButton = () => screen.getByRole('button', { name: /^Record sale/ });
async function sellOne() {
  await pickItem('Test Bulb 9W');
  fireEvent.click(saveButton());
  await screen.findByLabelText('Sale receipt');
}

beforeEach(() => {
  localStorage.clear();
  getCurrentPosition = vi.fn((ok: (p: unknown) => void) => ok({ coords: { latitude: 0.31396, longitude: 32.5811, accuracy: 12 } }));
  Object.defineProperty(navigator, 'geolocation', { value: { getCurrentPosition }, configurable: true });
  createSale.mockResolvedValue(sold);
});

afterEach(() => {
  cleanup();
  createSale.mockReset();
  sessionStorage.clear();
});

describe('the location question on Sell (issue #1153)', () => {
  it('is not on the sale form: Sell opens on the item search, and the first sale is never held for it', async () => {
    open();
    await screen.findByRole('combobox', { name: PICKER_LABEL }, { timeout: 4000 });
    expect(screen.queryByTestId('location-ask')).toBeNull();
    expect(screen.queryByText(ASK_REASON, { exact: false })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    await sellOne();
    expect(createSale).toHaveBeenCalledTimes(1);
    expect(createSale.mock.calls[0]?.[0]).not.toHaveProperty('location');
    expect(getCurrentPosition).not.toHaveBeenCalled();
  });

  it('asks once under the saved sale, after New sale; Allow asks the phone and the next sale carries the position', async () => {
    open();
    await sellOne();
    const line = screen.getByTestId('location-ask-after-sale');
    expect(line.textContent).toContain(ASK_REASON);
    // Under the sale: New sale, the screen's next step, comes first.
    const next = screen.getByRole('button', { name: 'New sale' });
    expect(next.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    expect(getCurrentPosition).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('bms.entry-location')).toBe('yes');
    await waitFor(() => expect(screen.queryByTestId('location-ask-after-sale')).toBeNull());
    fireEvent.click(next);
    await waitFor(() => expect(getCurrentPosition.mock.calls.length).toBeGreaterThan(1));
    expect(screen.queryByTestId('location-ask')).toBeNull();
    await sellOne();
    expect(createSale.mock.calls[1]?.[0]).toMatchObject({ location: { latitude: 0.31396, longitude: 32.5811, accuracy_m: 12 } });
    expect(screen.queryByTestId('location-ask-after-sale')).toBeNull();
  });

  it('after No thanks it is never asked again, the phone is never asked, and sales go on without a position', async () => {
    open();
    await sellOne();
    fireEvent.click(screen.getByRole('button', { name: 'No thanks' }));
    expect(screen.queryByTestId('location-ask-after-sale')).toBeNull();
    expect(localStorage.getItem('bms.entry-location')).toBe('no');
    fireEvent.click(screen.getByRole('button', { name: 'New sale' }));
    await sellOne();
    expect(screen.queryByTestId('location-ask-after-sale')).toBeNull();
    expect(createSale.mock.calls[1]?.[0]).not.toHaveProperty('location');
    expect(getCurrentPosition).not.toHaveBeenCalled();
  });

  it('a refusal in the phone after Allow is remembered as no', async () => {
    getCurrentPosition.mockImplementation((_ok: unknown, fail: (e: unknown) => void) => fail({ code: 1, PERMISSION_DENIED: 1 }));
    open();
    await sellOne();
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    expect(localStorage.getItem('bms.entry-location')).toBe('no');
  });
});

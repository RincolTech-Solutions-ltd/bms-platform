// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { reorder, type Reorder } from '../../../api/reorder';
import { mockMe } from '../../../api/retail-mock';
import { router as appRouter } from '../../../app/router';
import { StaffContext } from '../context';
import { LeadDaysPage, ReorderView } from './reorder';

// Running out is a report, not a form (issue #1150, ADR-177, FR-RET-124, review of #1173): no Save or Enter on it can make
// orders, its one action makes the drafts once, and a supplier's delivery days are set on their own page, where bad input
// shows a field error and is never sent. Every name and figure is made up.

vi.setConfig({ testTimeout: 20000 });
configure({ asyncUtilTimeout: 10000 });

const ME = { ...mockMe('admin'), module_capabilities: { retail: ['purchasing'] }, permissions: [...(mockMe('admin').permissions ?? []), 'retail.purchase.create'] };
const SUPPLIER = 's0000000-0000-4000-8000-000000001150';

const PLAN: Reorder = {
  as_of: '2026-12-17',
  currency: 'UGX',
  truncated: false,
  suppliers: [
    {
      supplier_id: SUPPLIER, supplier_name: 'Test Supplier 01', lead_days_used: 7, total_minor: 2_000,
      lines: [{ branch_id: 'b1', branch_name: 'Test Shop 01', product_id: 'p1', description: 'Test Item 01', unit: 'piece', left: '0.000', on_order: '0.000', sold_per_week: '0.000', days_left: 0, buy_unit: 'piece', pack_factor: '1.000', qty: '1.000', cost_minor: 2_000, line_total_minor: 2_000 }],
    },
  ],
};

function show(ui: ReactElement, client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff'] }) });
  render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={client}>
        <StaffContext.Provider value={{ me: ME, branch: null, signOut: () => undefined }}>{ui}</StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Running out', () => {
  it('draws no form: one Make draft orders action, sent once, and an out now item with its one piece', () => {
    const onMake = vi.fn();
    show(<ReorderView plan={PLAN} onMake={onMake} busy={false} error={null} />);
    expect(document.querySelector('form')).toBeNull();
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    expect(screen.getByText(/Out now\. Test Shop 01: 0 piece left, none sold in 8 weeks while out\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Make 1 draft order' }));
    expect(onMake).toHaveBeenCalledTimes(1);
    expect(onMake).toHaveBeenCalledWith([{ supplier_id: SUPPLIER, branch_id: 'b1', product_id: 'p1', unit_id: undefined, qty: '1', cost_minor: 2_000 }]);
  });

  it('opens the delivery days of a supplier on their own page', () => {
    show(<ReorderView plan={PLAN} onMake={vi.fn()} busy={false} error={null} />);
    expect(screen.getByRole('link', { name: 'Change delivery days' }).getAttribute('href')).toBe(`/staff/retail/reorder/suppliers/${SUPPLIER}`);
  });
});

describe('Delivery days', () => {
  const page = () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['retail', 'reorder'], PLAN);
    vi.spyOn(reorder, 'plan').mockResolvedValue(PLAN);
    show(<LeadDaysPage supplierId={SUPPLIER} />, client);
  };

  it('shows a field error for bad input and never sends it, so the days are never cleared by mistake', async () => {
    const save = vi.spyOn(reorder, 'setLeadDays');
    const build = vi.spyOn(reorder, 'build');
    page();
    fireEvent.change(screen.getByLabelText(/Days Test Supplier 01 takes to deliver/), { target: { value: 'abc' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save delivery days' }));
    expect(await screen.findByText(/Type the days as a whole number, like 7\./)).toBeTruthy();
    expect(screen.getByLabelText(/Days Test Supplier 01 takes to deliver/).getAttribute('aria-invalid')).toBe('true');
    expect(save).not.toHaveBeenCalled();
    expect(build).not.toHaveBeenCalled();
  });

  it('saves whole days and makes no order', async () => {
    const save = vi.spyOn(reorder, 'setLeadDays').mockResolvedValue({ supplier_id: SUPPLIER, lead_days: 10 });
    const build = vi.spyOn(reorder, 'build');
    page();
    fireEvent.change(screen.getByLabelText(/Days Test Supplier 01 takes to deliver/), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save delivery days' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(SUPPLIER, 10));
    expect(build).not.toHaveBeenCalled();
  });
});

// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter, type AnyRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState, type ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../api/client';
import { businessToday, lastDays, retail } from '../../api/retail';
import { createMockRetail, mockMe } from '../../api/retail-mock';
import { router as appRouter } from '../router';
import { StaffContext } from '../../areas/staff/context';
import { blankLanded, buildLandedRequest, type LandedForm } from '../../areas/staff/retail/landed-state';
import { blankBill, buildBillRequest, type BillForm } from '../../areas/staff/retail/payables-state';
import { otherDays, takeDays } from './days-kit';

// The screens issue #988 moved onto the shared DateField and DateRangeFields (review of #990): each keeps its labels, the limits
// it had before and nothing more, its required marks, and sends the same days. Every name, number and day is invented.

const insights = { brief: vi.fn(), portfolio: vi.fn(), revenue: vi.fn(), members: vi.fn(), panels: vi.fn() };
vi.mock('../../api/insights', async (original) => {
  const real = await original<typeof import('../../api/insights')>();
  const never = () => new Promise(() => undefined);
  return { ...real, insights: new Proxy({}, { get: (_, key) => (insights as Record<string | symbol, unknown>)[key] ?? never }) };
});

const addAiAddonPrice = vi.fn();
vi.mock('../../api/operator', async (original) => {
  const real = await original<typeof import('../../api/operator')>();
  return { ...real, aiAddon: async () => ({ prices: [], tenants_on: 0 }), addAiAddonPrice: (...a: unknown[]) => addAiAddonPrice(...a) };
});

const { Insights } = await import('../../areas/staff/insights/page');
const { AddonPriceSection } = await import('../../areas/platform/addon');
const { OrdersReportPage } = await import('../../areas/staff/retail/orders-report');
const { SupplierStatementPage } = await import('../../areas/staff/retail/supplier-statement');
const { BillFormView } = await import('../../areas/staff/retail/supplier-bill-new');
const { LandedFormView } = await import('../../areas/staff/retail/landed-cost-new');

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const SUPPLIER = '00000000-0000-4000-8000-0000000000c1';
const ADMIN: Me = { ...mockMe('admin'), modules: ['retail', 'lending'] } as Me;

function input(label: string, root: HTMLElement = document.body): HTMLInputElement {
  return within(root).getByLabelText(label) as HTMLInputElement;
}

/** The limits and marks of a date field, as the browser reads them. */
const limits = (el: HTMLInputElement) => ({ type: el.type, min: el.getAttribute('min'), max: el.getAttribute('max'), required: el.getAttribute('aria-required') });

async function shell(ui: ReactElement, url = '/staff', me: Me = ADMIN) {
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: [url] }) });
  await router.load();
  render(
    <RouterContextProvider router={router as AnyRouter}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaffContext.Provider value={{ me, branch: 'all' }}>{ui}</StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
}

describe('the screens on the shared date fields (#988)', () => {
  it('insights: the days button asks for the days, up to today, its two long choices among them (#1507)', async () => {
    await shell(<Insights />, '/staff/insights', { ...ADMIN, permissions: [...(ADMIN.permissions ?? []), 'lending.insights.read'] } as Me);
    await screen.findByRole('button', { name: 'Days: This month' });
    const sheet = otherDays();
    expect(limits(input('To', sheet))).toMatchObject({ type: 'date', max: businessToday() });
    fireEvent.change(input('From', sheet), { target: { value: '2026-10-01' } });
    fireEvent.change(input('To', sheet), { target: { value: '2026-10-20' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Show these days' }));
    await waitFor(() => expect(insights.brief).toHaveBeenLastCalledWith(expect.objectContaining({ from: '2026-10-01', to: '2026-10-20' })));
    // Any other days are for now only; a choice Insights knows by its name opens the page next time.
    expect(Object.values(localStorage)).not.toContain('custom');
    for (const [words, kept, days] of [['Last 90 days', 'quarter', 90], ['Last 12 months', 'year', 365]] as const) {
      takeDays(words);
      expect(screen.getByRole('button', { name: `Days: ${words}` })).toBeTruthy();
      await waitFor(() => expect(insights.brief).toHaveBeenLastCalledWith(expect.objectContaining(lastDays(days))));
      expect(Object.values(localStorage)).toContain(kept);
    }
    localStorage.clear();
  });

  it('insights: the range and Group by are in the address, each a history step Back undoes (issue #1075, review of 3b52dde)', async () => {
    window.history.replaceState({ __TSR_index: 0 }, '', '/staff/insights');
    await shell(<Insights />, '/staff/insights', { ...ADMIN, permissions: [...(ADMIN.permissions ?? []), 'lending.insights.read'] } as Me);
    const filters = await screen.findByRole('form', { name: 'Filters' });
    const sheet = otherDays();
    fireEvent.change(input('From', sheet), { target: { value: '2026-10-01' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Show these days' }));
    expect(new URLSearchParams(window.location.search).get('range')).toBe(`custom~2026-10-01~${businessToday()}`);
    fireEvent.change(within(filters).getByLabelText('Group by'), { target: { value: 'week' } });
    expect(new URLSearchParams(window.location.search).get('grain')).toBe('week');
    window.history.back();
    await waitFor(() => expect((within(filters).getByLabelText('Group by') as HTMLSelectElement).value).toBe(''));
    expect(screen.getByRole('button', { name: /^Days: 1 Oct/ })).toBeTruthy();
    window.history.back();
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('range')).toBeNull());
    window.history.replaceState(null, '', '/');
  });

  it('insights: Back to Last 12 months says so on the button again (review of #1531)', async () => {
    window.history.replaceState({ __TSR_index: 0 }, '', '/staff/insights');
    await shell(<Insights />, '/staff/insights', { ...ADMIN, permissions: [...(ADMIN.permissions ?? []), 'lending.insights.read'] } as Me);
    await screen.findByRole('button', { name: 'Days: This month' });
    for (const words of ['Last 12 months', 'Last 30 days']) {
      takeDays(words);
      expect(screen.getByRole('button', { name: `Days: ${words}` })).toBeTruthy();
      await new Promise((r) => setTimeout(r, 400));
    }
    window.history.back();
    await screen.findByRole('button', { name: 'Days: Last 12 months' });
    window.history.replaceState(null, '', '/');
    localStorage.clear();
  });

  it('orders report: at most 366 days, as the server takes, said in the sheet (review of #1531)', async () => {
    Object.assign(retail, createMockRetail());
    await shell(<OrdersReportPage />, '/staff/retail/orders-report');
    const sheet = otherDays();
    fireEvent.change(input('From', sheet), { target: { value: '2024-01-01' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Show these days' }));
    expect(within(sheet).getByText('Choose at most 366 days.')).toBeTruthy();
  });

  it('supplier statement: opens on the last 90 days with nothing to fill in, and asks for the days chosen (#1507)', async () => {
    const statement = vi.fn(async () => ({ supplier_id: SUPPLIER, supplier_name: 'Test Supplier 01', from: '', to: '', opening_minor: 0, closing_minor: 0, lines: [] }));
    Object.assign(retail, createMockRetail(), { supplierStatement: statement });
    await shell(<SupplierStatementPage />, `/staff/retail/suppliers/${SUPPLIER}/statement`, { ...ADMIN, module_capabilities: { retail: ['purchasing'] } } as Me);
    const label = 'Days of the statement';
    await screen.findByRole('button', { name: new RegExp(`^${label}: `) });
    await waitFor(() => expect(statement).toHaveBeenLastCalledWith(SUPPLIER, lastDays(90)));
    expect(document.querySelector('main input')).toBeNull();
    const sheet = otherDays(label);
    fireEvent.change(input('From', sheet), { target: { value: '2026-10-05' } });
    fireEvent.change(input('To', sheet), { target: { value: '2026-09-30' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Show these days' }));
    expect(within(sheet).getByText('From must not be after To.')).toBeTruthy();
    fireEvent.change(input('From', sheet), { target: { value: '2026-09-01' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Show these days' }));
    await waitFor(() => expect(statement).toHaveBeenLastCalledWith(SUPPLIER, { from: '2026-09-01', to: '2026-09-30' }));
    // No last day, as before: a bill can carry a date after today.
    const again = otherDays(label);
    expect(limits(input('To', again)).max).toBeNull();
    fireEvent.change(input('To', again), { target: { value: '2099-01-31' } });
    fireEvent.click(within(again).getByRole('button', { name: 'Show these days' }));
    await waitFor(() => expect(statement).toHaveBeenLastCalledWith(SUPPLIER, { from: '2026-09-01', to: '2099-01-31' }));
  });

  it('platform add-on: Starts on keeps no limit and is sent as effective_from', async () => {
    addAiAddonPrice.mockResolvedValue({ prices: [], tenants_on: 0 });
    await shell(<AddonPriceSection />);
    const form = await screen.findByRole('form', { name: 'Set the add-on price' });
    const from = input('Starts on (empty is today)', form);
    expect(limits(from)).toEqual({ type: 'date', min: null, max: null, required: null });
    fireEvent.change(input('Monthly price (UGX)', form), { target: { value: '50000' } });
    fireEvent.change(from, { target: { value: '2026-12-01' } });
    fireEvent.change(input('Why (kept with the price)', form), { target: { value: 'Test reason for the new price' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save the price' }));
    await waitFor(() => expect(addAiAddonPrice).toHaveBeenCalledWith(expect.objectContaining({ monthly_minor: 50000, effective_from: '2026-12-01' })));
  });

  it('supplier bill: Invoice date and Due on keep no limit and reach the request', () => {
    let last: BillForm = { ...blankBill('2026-10-12'), supplierId: SUPPLIER };
    function Harness() {
      const [form, setForm] = useState(last);
      return <BillFormView form={form} suppliers={[{ id: SUPPLIER, name: 'Test Supplier 01' }] as never} onChange={(f) => { last = f; setForm(f); }} onSubmit={() => undefined} />;
    }
    render(<Harness />);
    for (const label of ['Invoice date', 'Due on']) expect(limits(input(label))).toEqual({ type: 'date', min: null, max: null, required: null });
    fireEvent.change(input('Invoice date'), { target: { value: '2026-10-10' } });
    fireEvent.change(input('Due on'), { target: { value: '2026-11-09' } });
    expect(buildBillRequest(last)).toMatchObject({ bill_date: '2026-10-10', due_date: '2026-11-09' });
  });

  it('landed cost: Date of the charges and Due on keep no limit and reach the request', () => {
    let last: LandedForm = { ...blankLanded('2026-10-12'), supplierId: SUPPLIER };
    function Harness() {
      const [form, setForm] = useState(last);
      return <LandedFormView form={form} suppliers={[{ id: SUPPLIER, name: 'Test Forwarder 01' }] as never} picker={null} onChange={(f) => { last = f; setForm(f); }} onReview={() => undefined} />;
    }
    render(<Harness />);
    for (const label of ['Date of the charges', 'Due on']) expect(limits(input(label))).toEqual({ type: 'date', min: null, max: null, required: null });
    fireEvent.change(input('Date of the charges'), { target: { value: '2026-10-11' } });
    fireEvent.change(input('Due on'), { target: { value: '2026-12-01' } });
    expect(buildLandedRequest(last)).toMatchObject({ cost_date: '2026-10-11', due_date: '2026-12-01' });
  });
});

describe('price lists on the shared date fields (#988)', () => {
  it('keeps the First day from today and the Last day open, and sends both', async () => {
    const product = { id: '00000000-0000-4000-8000-0000000000c2', code: 'T001', description: 'Test Lamp 15W', unit: 'piece', unit_id: '00000000-0000-4000-8000-0000000000c3', sell_minor: 6000, cost_minor: 3000 };
    Object.assign(retail, createMockRetail(), { listProducts: async () => [product] });
    const { AddPriceForm } = await import('../../areas/staff/retail/price-lists');
    const onSubmit = vi.fn();
    await shell(<AddPriceForm today="2026-10-12" onSubmit={onSubmit} onCancel={() => undefined} />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'test' } });
    fireEvent.click((await screen.findAllByRole('option'))[0]!);
    const first = input('First day');
    const last = input('Last day (leave empty for no end)');
    expect(limits(first)).toEqual({ type: 'date', min: '2026-10-12', max: null, required: null });
    expect(limits(last)).toEqual({ type: 'date', min: null, max: null, required: null });
    fireEvent.change(first, { target: { value: '2026-10-20' } });
    fireEvent.change(last, { target: { value: '2026-12-31' } });
    expect(limits(last).min).toBeNull();
    expect(limits(first).max).toBeNull();
    fireEvent.change(input('Price for one piece'), { target: { value: '5000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save price' }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ validFrom: '2026-10-20', validTo: '2026-12-31' }));
  });
});

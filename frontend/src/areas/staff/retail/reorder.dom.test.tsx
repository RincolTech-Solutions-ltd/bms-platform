// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { reorder, type Reorder, type ReorderBuilt, type ReorderSupplier } from '../../../api/reorder';
import { mockMe } from '../../../api/retail-mock';
import { router as appRouter } from '../../../app/router';
import { StaffContext } from '../context';
import { RetailError, type PurchaseOrder } from '../../../api/retail';
import { SHARE_FAILED, ShareOrder } from './purchase-order';
import { LeadDaysListPage, LeadDaysPage, ReorderPage, ReorderView, leadDaysWords } from './reorder';

// Running out is a report, not a form (issue #1150, ADR-177, FR-RET-125, review of #1173): no Save or Enter on it can make
// orders, its one action makes the drafts once, and a supplier's delivery days are set on their own page, where bad input
// shows a field error and is never sent. Every name and figure is made up.

vi.setConfig({ testTimeout: 20000 });
configure({ asyncUtilTimeout: 10000 });

const ME = { ...mockMe('admin'), module_capabilities: { retail: ['purchasing'] }, permissions: [...(mockMe('admin').permissions ?? []), 'retail.purchase.create'] };
const SUPPLIER = 's0000000-0000-4000-8000-000000001150';

const GROUP: ReorderSupplier = {
  supplier_id: SUPPLIER, supplier_name: 'Test Supplier 01', active: true, lead_days_used: 7, total_minor: 2_000,
  lines: [{ branch_id: 'b1', branch_name: 'Test Shop 01', product_id: 'p1', description: 'Test Item 01', unit: 'piece', left: '0.000', on_order: '0.000', sold_per_week: '0.000', days_left: 0, buy_unit: 'piece', pack_factor: '1.000', qty: '1.000', cost_minor: 2_000, line_total_minor: 2_000 }],
};

const PLAN: Reorder = { as_of: '2026-12-17', currency: 'UGX', truncated: false, suppliers: [GROUP] };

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
    show(<ReorderView plan={PLAN} onMake={onMake} busy={null} error={null} />);
    expect(document.querySelector('form')).toBeNull();
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    expect(screen.getByText(/Out now\. Test Shop 01: 0 pieces left, none sold in 8 weeks while out\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Make 1 draft order' }));
    expect(onMake).toHaveBeenCalledTimes(1);
    expect(onMake).toHaveBeenCalledWith([{ supplier_id: SUPPLIER, branch_id: 'b1', product_id: 'p1', unit_id: undefined, qty: '1', cost_minor: 2_000 }], 'all');
  });

  it('hides Make draft orders once orders are made from the plan on screen', () => {
    show(<ReorderView plan={PLAN} onMake={vi.fn()} busy={null} made={() => true} error={null} />);
    expect(screen.queryByRole('button', { name: /Make .*draft order/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Make this order' })).toBeNull();
  });

  it('makes one supplier alone from its card', () => {
    const onMake = vi.fn();
    show(<ReorderView plan={PLAN} onMake={onMake} busy={null} error={null} />);
    fireEvent.click(screen.getByRole('button', { name: 'Make this order' }));
    expect(onMake).toHaveBeenCalledWith([{ supplier_id: SUPPLIER, branch_id: 'b1', product_id: 'p1', unit_id: undefined, qty: '1', cost_minor: 2_000 }], SUPPLIER);
  });

  it('opens every supplier\'s delivery days from the top of the list (review of #1173)', () => {
    show(<ReorderView plan={{ ...PLAN, suppliers: [] }} onMake={vi.fn()} busy={null} error={null} />);
    expect(screen.getByRole('link', { name: 'Delivery days of your suppliers' }).getAttribute('href')).toBe('/staff/retail/reorder/suppliers');
  });
});

// JUSTIFICATION-A3: the review of #1173 round 4 must-fix 1 and 5: a list too long for one tap, and the double tap race.
describe('Running out with more orders than one tap makes (review of #1173)', () => {
  // 3 shops and 8 suppliers: 24 orders, past the 20 one request makes.
  const suppliers: ReorderSupplier[] = Array.from({ length: 8 }, (_, s) => ({
    ...GROUP,
    supplier_id: `s0000000-0000-4000-8000-00000000000${s}`,
    supplier_name: `Test Supplier 0${s + 1}`,
    lines: ['b1', 'b2', 'b3'].map((b) => ({ ...(GROUP.lines ?? [])[0], branch_id: b, branch_name: `Test Shop ${b}` })),
  }));
  const BIG: Reorder = { ...PLAN, suppliers };

  it('offers no Make all that would be refused, says why, and keeps Make these orders on every card', () => {
    const onMake = vi.fn();
    show(<ReorderView plan={BIG} onMake={onMake} busy={null} error={null} />);
    expect(screen.queryByRole('button', { name: /Make all/ })).toBeNull();
    expect(screen.getByText(/Too many orders for one tap/)).toBeTruthy();
    const cards = screen.getAllByRole('button', { name: 'Make these 3 orders' });
    expect(cards).toHaveLength(8);
    fireEvent.click(cards[0] as HTMLElement);
    expect(onMake).toHaveBeenCalledTimes(1);
    expect(onMake.mock.calls[0]?.[0]).toHaveLength(3);
    expect(onMake.mock.calls[0]?.[1]).toBe('s0000000-0000-4000-8000-000000000000');
  });

  it('shows a way out when a tap is refused', () => {
    show(<ReorderView plan={PLAN} onMake={vi.fn()} busy={null} error={new RetailError('At most 20 orders at once.', 422, 'validation_failed')} />);
    expect(screen.getByText(/No order was made by that tap\. Try again, or make each supplier's orders with Make this order on its card\./)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Make this order' })).toBeTruthy();
  });

  it('holds every Make action while a press is in flight', () => {
    show(<ReorderView plan={BIG} onMake={vi.fn()} busy="s0000000-0000-4000-8000-000000000000" error={null} />);
    const cards = screen.getAllByRole('button', { name: 'Make these 3 orders' });
    expect(cards[0]?.getAttribute('aria-busy')).toBe('true');
    expect(cards.slice(1).every((b) => (b as HTMLButtonElement).disabled)).toBe(true);
  });
});

describe('Running out and a list that reloads during a press (review of #1173)', () => {
  it('makes the orders once: a reload landing mid-press brings no button back and spends no second key', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // The first list, then a reload that lands while the orders are being made, then the reload after them, which hangs.
    vi.spyOn(reorder, 'plan').mockResolvedValueOnce(PLAN).mockResolvedValueOnce(PLAN).mockReturnValue(new Promise<Reorder>(() => undefined));
    let answer: (b: ReorderBuilt) => void = () => undefined;
    const build = vi.spyOn(reorder, 'build').mockReturnValue(new Promise<ReorderBuilt>((resolve) => { answer = resolve; }));
    show(<ReorderPage />, client);
    fireEvent.click(await screen.findByRole('button', { name: 'Make 1 draft order' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Make 1 draft order' }).getAttribute('aria-busy')).toBe('true'));
    expect((screen.getByRole('button', { name: 'Make this order' }) as HTMLButtonElement).disabled).toBe(true);
    // A window-focus reload lands while the press is in flight: nothing can be pressed again.
    await client.refetchQueries({ queryKey: ['retail', 'reorder'] });
    fireEvent.click(screen.getByRole('button', { name: 'Make 1 draft order' }));
    fireEvent.click(screen.getByRole('button', { name: 'Make this order' }));
    expect(build).toHaveBeenCalledTimes(1);
    answer({ orders: [{ id: 'o1', order_no: 'PO-0001', supplier_name: 'Test Supplier 01', total_minor: 2_000 } as PurchaseOrder] });
    expect(await screen.findByText('Orders made')).toBeTruthy();
    // The list on screen is the one that reloaded mid-press, older than the answer: no button comes back.
    expect(screen.queryByRole('button', { name: /Make .*order/ })).toBeNull();
    expect(build).toHaveBeenCalledTimes(1);
  });

  it('makes the drafts once: while the new list is still loading on a slow line there is no button to tap again', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // The first list loads; the reload after the orders never answers, as on a slow line.
    vi.spyOn(reorder, 'plan').mockResolvedValueOnce(PLAN).mockReturnValue(new Promise<Reorder>(() => undefined));
    const build = vi.spyOn(reorder, 'build').mockResolvedValue({ orders: [{ id: 'o1', order_no: 'PO-0001', supplier_name: 'Test Supplier 01', total_minor: 2_000 }] });
    show(<ReorderPage />, client);
    fireEvent.click(await screen.findByRole('button', { name: 'Make 1 draft order' }));
    expect(await screen.findByText('Orders made')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Make 1 draft order' })).toBeNull();
    expect(build).toHaveBeenCalledTimes(1);
  });

  it('opens the delivery days of a supplier on their own page', () => {
    show(<ReorderView plan={PLAN} onMake={vi.fn()} busy={null} error={null} />);
    expect(screen.getByRole('link', { name: 'Change delivery days' }).getAttribute('href')).toBe(`/staff/retail/reorder/suppliers/${SUPPLIER}`);
  });
});

describe('Running out with a supplier no longer in use', () => {
  const INACTIVE: Reorder = { ...PLAN, suppliers: [{ ...GROUP, active: false }] };

  it('lists its items under it as not in use, not as never bought, with no order and no Make action', () => {
    show(<ReorderView plan={INACTIVE} onMake={vi.fn()} busy={null} error={null} />);
    expect(screen.getByText('Test Supplier 01 (not in use)')).toBeTruthy();
    expect(screen.getByText(/last bought from a supplier that is no longer in use/)).toBeTruthy();
    expect(screen.queryByText(/never bought from a supplier/)).toBeNull();
    expect(screen.queryByText(/^Order /)).toBeNull();
    expect(screen.queryByRole('button', { name: /Make .*draft order/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Make this order' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Change delivery days' })).toBeNull();
  });
});

describe('Delivery days', () => {
  // The page reads the supplier itself: the Running out list is never asked.
  const page = (leadDays?: number) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const plan = vi.spyOn(reorder, 'plan');
    vi.spyOn(reorder, 'leadDays').mockResolvedValue({ supplier_id: SUPPLIER, supplier_name: 'Test Supplier 01', active: true, lead_days: leadDays, lead_days_used: leadDays ?? 7 });
    show(<LeadDaysPage supplierId={SUPPLIER} />, client);
    return plan;
  };
  const field = () => screen.findByLabelText(/Days Test Supplier 01 takes to deliver/);

  it('opens a supplier with nothing running out with its saved days, and saving them unchanged sends nothing', async () => {
    const save = vi.spyOn(reorder, 'setLeadDays');
    const plan = page(60);
    expect(((await field()) as HTMLInputElement).value).toBe('60');
    fireEvent.click(screen.getByRole('button', { name: 'Save delivery days' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(save).not.toHaveBeenCalled();
    expect(plan).not.toHaveBeenCalled();
  });

  it('clears the days only when the box that held them is emptied on purpose', async () => {
    const save = vi.spyOn(reorder, 'setLeadDays').mockResolvedValue({ supplier_id: SUPPLIER, active: true, lead_days_used: 7 });
    page(60);
    fireEvent.change(await field(), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save delivery days' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(SUPPLIER, null));
  });

  it('shows a field error for bad input and never sends it, so the days are never cleared by mistake', async () => {
    const save = vi.spyOn(reorder, 'setLeadDays');
    const build = vi.spyOn(reorder, 'build');
    page();
    fireEvent.change(await field(), { target: { value: 'abc' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save delivery days' }));
    expect(await screen.findByText(/Type the days as a whole number, like 7\./)).toBeTruthy();
    expect(screen.getByLabelText(/Days Test Supplier 01 takes to deliver/).getAttribute('aria-invalid')).toBe('true');
    expect(save).not.toHaveBeenCalled();
    expect(build).not.toHaveBeenCalled();
  });

  it('saves whole days and makes no order', async () => {
    const save = vi.spyOn(reorder, 'setLeadDays').mockResolvedValue({ supplier_id: SUPPLIER, active: true, lead_days: 10, lead_days_used: 10 });
    const build = vi.spyOn(reorder, 'build');
    page();
    fireEvent.change(await field(), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save delivery days' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(SUPPLIER, 10));
    expect(build).not.toHaveBeenCalled();
  });
});

describe('Delivery days of your suppliers (review of #1173)', () => {
  it('lists every supplier in use with their days, each opening its own page, and sends nothing', async () => {
    const save = vi.spyOn(reorder, 'setLeadDays');
    vi.spyOn(reorder, 'leadDaysList').mockResolvedValue({
      truncated: false,
      suppliers: [
        { supplier_id: SUPPLIER, supplier_name: 'Test Supplier 01', active: true, lead_days: 10, lead_days_used: 10 },
        { supplier_id: 's0000000-0000-4000-8000-000000001151', supplier_name: 'Test Supplier 02', active: true, lead_days_used: 7 },
      ],
    });
    show(<LeadDaysListPage />);
    const first = await screen.findByRole('link', { name: 'Test Supplier 01' });
    expect(first.getAttribute('href')).toBe(`/staff/retail/reorder/suppliers/${SUPPLIER}`);
    expect(screen.getByText('Delivers in 10 days')).toBeTruthy();
    expect(screen.getByText('Not set, 7 days used')).toBeTruthy();
    expect(document.querySelector('form')).toBeNull();
    expect(save).not.toHaveBeenCalled();
  });

  it('says the days in words', () => {
    expect(leadDaysWords({ lead_days: 0, lead_days_used: 0 })).toBe('Delivers in 0 days');
    expect(leadDaysWords({ lead_days_used: 7 })).toBe('Not set, 7 days used');
  });
});

// JUSTIFICATION-A3: the review of #1173 asked that a failed share shows a message; these are its tests.
describe('Share on WhatsApp', () => {
  const ORDER = { id: 'o1', order_no: 'PO-0001', status: 'sent', supplier_name: 'Test Supplier 01' } as PurchaseOrder;
  const tap = () => fireEvent.click(screen.getByRole('button', { name: 'Share on WhatsApp' }));

  afterEach(() => {
    Reflect.deleteProperty(navigator, 'share');
    Reflect.deleteProperty(navigator, 'canShare');
  });

  it('says why when the server refuses the order', async () => {
    vi.spyOn(reorder, 'orderPdf').mockRejectedValue(new RetailError('Only an order that was approved and sent is shared with the supplier. Send this one first.', 409, 'order_not_shareable'));
    show(<ShareOrder order={ORDER} />);
    tap();
    expect((await screen.findByRole('alert')).textContent).toBe('Only an order that was approved and sent is shared with the supplier. Send this one first.');
  });

  it('asks to try again when the PDF does not load', async () => {
    vi.spyOn(reorder, 'orderPdf').mockRejectedValue(new TypeError('Failed to fetch'));
    show(<ShareOrder order={ORDER} />);
    tap();
    expect((await screen.findByRole('alert')).textContent).toBe(SHARE_FAILED);
  });

  it('shows nothing wrong when the share options are closed', async () => {
    vi.spyOn(reorder, 'orderPdf').mockResolvedValue(new Blob(['%PDF'], { type: 'application/pdf' }));
    const share = vi.fn(() => Promise.reject(new DOMException('cancelled', 'AbortError')));
    Object.defineProperty(navigator, 'share', { value: share, configurable: true, writable: true });
    Object.defineProperty(navigator, 'canShare', { value: vi.fn(() => true), configurable: true, writable: true });
    show(<ShareOrder order={ORDER} />);
    tap();
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Share on WhatsApp' }).getAttribute('aria-busy')).toBeNull());
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

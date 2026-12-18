// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { Me } from '../../../api/client';
import type { Sale } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';
import { ReturnFormView } from './return-new';
import { backOf, blankReturn, type ReturnForm } from './returns-state';
import { ReturnGoodsButton, SaleList } from './sales';

// Issue #1287: Return goods is a real button wherever a sale or a sale line shows, only while returns are on and for whoever
// may take goods back at the sale's branch; from a line the form opens with that line first. Fabricated names and amounts.

afterEach(cleanup);

const admin = mockMe('admin');
const withReturns = (me: Me, on = true): Me => ({ ...me, module_capabilities: { ...me.module_capabilities, retail: on ? ['returns'] : [] } });
const branch = admin.branches?.[0]?.id ?? '';
const sale = (over: Partial<Sale> = {}): Sale => ({
  id: 's1', sale_no: 'RS00000001', branch_id: branch, sale_date: '2026-12-01', payment_method: 'cash', status: 'completed', total_minor: 3000, paid_minor: 3000, balance_minor: 0,
  lines: [
    { id: 'l1', line_no: 1, product_id: 'p1', description: 'Test Item 01', qty: '1.000', unit_price_minor: 1000, line_total_minor: 1000 },
    { id: 'l2', line_no: 2, product_id: 'p2', description: 'Test Item 02', qty: '2.000', unit_price_minor: 1000, line_total_minor: 2000 },
  ],
  ...over,
});

async function shown(me: Me, node: ReactNode) {
  const router = createRouter({ routeTree: createRootRoute({ component: () => <>{node}</> }), history: createMemoryHistory({ initialEntries: ['/'] }) });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch }}>
        <RouterProvider router={router} />
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(document.body.textContent).not.toBe(''));
}

describe('the Return goods button', () => {
  it('opens the return form of the sale, as a button', async () => {
    await shown(withReturns(admin), <ReturnGoodsButton sale={sale()} />);
    const link = await screen.findByRole('link', { name: 'Return goods from sale RS00000001' });
    expect(link.getAttribute('href')).toBe('/staff/retail/returns/new/s1');
    expect(link.className).toBe('btn');
  });

  it('names the line it was pressed on, so the form opens with it', async () => {
    await shown(withReturns(admin), <ReturnGoodsButton sale={sale()} lineId="l2" small />);
    const link = await screen.findByRole('link', { name: 'Return Test Item 02 from sale RS00000001' });
    expect(link.getAttribute('href')).toBe('/staff/retail/returns/new/s1?line=l2');
  });

  it('is on each sale card of a list', async () => {
    await shown(withReturns(admin), <SaleList items={[sale(), sale({ id: 's2', sale_no: 'RS00000002' })]} today="2026-12-18" onOpen={() => undefined} />);
    expect(await screen.findAllByTestId('return-goods')).toHaveLength(2);
  });

  it('is hidden without the permission, with returns off, and on a deleted sale', async () => {
    const noReturn = { ...admin, permissions: (admin.permissions ?? []).filter((p) => p !== 'retail.sale.return') };
    await shown(withReturns(noReturn), <p>list<ReturnGoodsButton sale={sale()} /></p>);
    expect(screen.queryByTestId('return-goods')).toBeNull();
    cleanup();
    await shown(withReturns(admin, false), <p>list<ReturnGoodsButton sale={sale()} /></p>);
    expect(screen.queryByTestId('return-goods')).toBeNull();
    cleanup();
    await shown(withReturns(admin), <p>list<ReturnGoodsButton sale={sale({ status: 'voided' })} /></p>);
    expect(screen.queryByTestId('return-goods')).toBeNull();
  });
});

describe('the return form opened from a line', () => {
  it('lists that line first with its quantity box ready', () => {
    function Form() {
      const [form, setForm] = useState<ReturnForm>(blankReturn());
      return <ReturnFormView sale={sale()} back={backOf([])} form={form} branches={admin.branches ?? []} onChange={setForm} onSubmit={() => undefined} firstLine="l2" />;
    }
    render(<Form />);
    const rows = [...document.querySelectorAll('[data-testid^="return-row-"]')].map((r) => r.getAttribute('data-testid'));
    expect(rows).toEqual(['return-row-l2', 'return-row-l1']);
    expect(document.activeElement?.id).toBe('qty-l2');
  });
});

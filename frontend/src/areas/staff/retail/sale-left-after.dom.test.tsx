// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Sale } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';

// Issue #1277 (AppSheet parity gap 9): each line of an opened sale says how many of the item the shop had left just after it,
// from the movement's balance after that the server sends on the read of one sale. Fabricated names and figures.

vi.setConfig({ testTimeout: 20000 });

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
});

const { SaleDetail } = await import('./sales');

afterEach(cleanup);

const admin = mockMe('admin');
const branch = admin.branches?.[0]?.id ?? '';

function screenOf(node: ReactElement) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me: admin, branch }}>{node}</StaffContext.Provider>
    </QueryClientProvider>,
  );
}

const line = (id: string, description: string, left?: string) => ({
  id, line_no: 1, product_id: `p-${id}`, description, qty: '2', unit_price_minor: 5000, line_total_minor: 10000, ...(left !== undefined ? { left_after_qty: left } : {}),
});
const sale = (lines: NonNullable<Sale['lines']>): Sale => ({
  id: 's1', sale_no: 'S-000001', branch_id: branch, sale_date: '2026-12-10', payment_method: 'cash', status: 'completed', total_minor: 20000, paid_minor: 20000, balance_minor: 0, lines,
});

describe('stock left after each sale (issue #1277, FR-RET-03)', () => {
  it('shows Left after this sale on each line the server sent it for', () => {
    screenOf(<SaleDetail sale={sale([line('l1', 'Test Soap 01', '14.000'), line('l2', 'Test Sugar 01', '0.000')])} today="2026-12-10" />);
    const left = screen.getAllByTestId('left-after').map((n) => n.textContent);
    expect(left).toEqual(['Left after this sale: 14', 'Left after this sale: 0']);
  });

  it('shows nothing for a line the server sent no figure for (no stock access, or a list)', () => {
    screenOf(<SaleDetail sale={sale([line('l1', 'Test Soap 01')])} today="2026-12-10" />);
    expect(screen.queryByTestId('left-after')).toBeNull();
    expect(screen.queryByText(/Left after this sale/)).toBeNull();
  });
});

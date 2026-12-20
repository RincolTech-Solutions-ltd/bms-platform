// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { retail } from '../../../api/retail';
import { createMockRetail, mockMe } from '../../../api/retail-mock';
import { ALL_BRANCHES } from '../../../auth/branch';
import { StaffContext } from '../context';

// The Export of Purchase orders and Goods received (issue #1321, ADR-196): it carries the search and the status on screen.
// The retail adapter is the fabricated mock.

vi.setConfig({ testTimeout: 20000 });

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
});

const { exportsClient } = await import('../../../app/ui/ExportButton');
const { PurchaseOrdersPage } = await import('./purchase-orders');
const { GoodsReceivedPage } = await import('./goods-received');
const { RestocksPage } = await import('./restocks');

beforeEach(async () => {
  Object.assign(retail, createMockRetail());
  const read = await retail.capabilities();
  await retail.changeCapabilities({ purchasing: true }, read.version);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function screenOf(node: ReactElement) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me: { ...mockMe('admin'), module_capabilities: { retail: ['purchasing'] } }, branch: ALL_BRANCHES }}>{node}</StaffContext.Provider>
    </QueryClientProvider>,
  );
}

async function exported(key: string) {
  const run = { id: 'run-1', export_key: key, format: 'xlsx', status: 'queued', file_name: 'File.xlsx' };
  const create = vi.spyOn(exportsClient, 'create').mockResolvedValue(run);
  vi.spyOn(exportsClient, 'get').mockResolvedValue(run);
  fireEvent.click(await screen.findByRole('button', { name: 'Export' }));
  fireEvent.click(await screen.findByRole('button', { name: /Excel/ }));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  return create.mock.calls[0];
}

describe('the purchasing lists export what is on screen (issue #1321)', () => {
  it('Purchase orders sends its search', async () => {
    screenOf(<PurchaseOrdersPage />);
    fireEvent.change(await screen.findByLabelText('Search by order number or supplier'), { target: { value: 'Test Supplier' } });
    await waitFor(() => expect((screen.getByLabelText('Search by order number or supplier') as HTMLInputElement).value).toBe('Test Supplier'));
    await new Promise((r) => setTimeout(r, 600));
    const call = await exported('retail.export.purchase_orders');
    expect(call?.[0]).toBe('retail.export.purchase_orders');
    expect(call?.[2]).toMatchObject({ q: 'Test Supplier' });
  });

  it('Goods received sends its search', async () => {
    screenOf(<GoodsReceivedPage />);
    fireEvent.change(await screen.findByLabelText('Search by receipt, order, delivery note or supplier'), { target: { value: 'DN-01' } });
    await new Promise((r) => setTimeout(r, 600));
    const call = await exported('retail.export.goods_received');
    expect(call?.[0]).toBe('retail.export.goods_received');
    expect(call?.[2]).toMatchObject({ q: 'DN-01' });
  });

  it('Restocks sends the days on screen', async () => {
    screenOf(<RestocksPage />);
    const call = await exported('retail.export.restocks');
    expect(call?.[0]).toBe('retail.export.restocks');
    expect(call?.[2]).toMatchObject({ from: expect.any(String), to: expect.any(String) });
    expect(call?.[2]).not.toHaveProperty('status', 'all');
  });
});

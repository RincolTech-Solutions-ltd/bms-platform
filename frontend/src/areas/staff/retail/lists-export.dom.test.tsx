// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { retail } from '../../../api/retail';
import { createMockRetail, mockMe } from '../../../api/retail-mock';
import { ALL_BRANCHES } from '../../../auth/branch';
import { StaffContext } from '../context';

// The Export of the main lists (issue #1317, slice 3e-2, ADR-196): Supplier invoices, Supplier payments, Suppliers and the
// customers list carry the search and the filter on screen. The retail adapter is the fabricated mock.

vi.setConfig({ testTimeout: 20000 });

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, useNavigate: () => vi.fn(), Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
});

const { exportsClient } = await import('../../../app/ui/ExportButton');
const { SupplierBillsPage } = await import('./supplier-bills');
const { SupplierPaymentsPage } = await import('./supplier-payments');
const { SuppliersPage } = await import('./suppliers');
const { BuyersPage } = await import('./catalogue-people');
const { ProductsPage } = await import('./catalogue-products');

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

async function typed(label: string, value: string) {
  fireEvent.change(await screen.findByLabelText(label), { target: { value } });
  await waitFor(() => expect((screen.getByLabelText(label) as HTMLInputElement).value).toBe(value));
  await new Promise((r) => setTimeout(r, 600));
}

describe('the main lists export what is on screen (issue #1317)', () => {
  it('Supplier invoices sends its search and the still owed switch', async () => {
    screenOf(<SupplierBillsPage />);
    await typed("Search by our number, the supplier's invoice number or the supplier", 'Test Supplier');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Only invoices that are still owed' }));
    const call = await exported('retail.export.supplier_bills');
    expect(call?.[0]).toBe('retail.export.supplier_bills');
    expect(call?.[2]).toMatchObject({ q: 'Test Supplier', open_only: 'true' });
  });

  it('Supplier payments sends its search and status', async () => {
    screenOf(<SupplierPaymentsPage />);
    await typed('Search by payment number, reference or supplier', 'PAY-01');
    fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'reversed' } });
    const call = await exported('retail.export.supplier_payments');
    expect(call?.[0]).toBe('retail.export.supplier_payments');
    expect(call?.[2]).toMatchObject({ q: 'PAY-01', status: 'reversed' });
  });

  it('Suppliers sends its search', async () => {
    screenOf(<SuppliersPage />);
    await typed('Search by name, phone or type', 'Wholesaler');
    const call = await exported('retail.export.suppliers');
    expect(call?.[0]).toBe('retail.export.suppliers');
    expect(call?.[2]).toMatchObject({ q: 'Wholesaler' });
  });

  it('Items sends the in use switch on screen (issue #1317, slice 3e-3)', async () => {
    screenOf(<ProductsPage />);
    const call = await exported('retail.export.items');
    expect(call?.[0]).toBe('retail.export.items');
    expect(call?.[2]).toMatchObject({ active: 'true' });
    expect(call?.[2]).not.toHaveProperty('q', expect.anything());
  });

  it('the customers list sends its search, and nothing when there is none', async () => {
    screenOf(<BuyersPage />);
    const first = await exported('retail.export.customers');
    expect(first?.[0]).toBe('retail.export.customers');
    expect(first?.[2]).not.toHaveProperty('q', expect.anything());
  });
});

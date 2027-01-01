// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Purchase } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { router as appRouter } from '../../../app/router';
import { ALL_BRANCHES } from '../../../auth/branch';
import { StaffContext } from '../context';

// Files for staff (issue #1881): the For staff switch of the Export sheet, offered only where asked and off at first, and Send
// to staff on one opened purchase, which makes the PDF for staff of that purchase (and only the shop on screen) and hands it to
// the phone's share options, else downloads it. Fabricated ids, numbers and names.

const { ExportButton, exportsClient, FOR_STAFF_HINT } = await import('../../../app/ui/ExportButton');
const { SendToStaff, SEND_TO_STAFF, SHARE_PDF, SENT_DOWNLOADED } = await import('./send-to-staff');
const { api } = await import('../../../api/client');
const { RestockSaved } = await import('./restock');

const PURCHASE = { id: '00000000-0000-4000-8000-0000000000p1', purchase_no: 'P000001', status: 'posted', lines: [] } as unknown as Purchase;
const READY = { id: 'run-1', export_key: 'retail.export.restocks', format: 'pdf', status: 'ready', document_id: 'doc-1', file_name: 'Test Shop Past purchases for staff.pdf' };

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function screenOf(node: ReactElement, branch: string = ALL_BRANCHES) {
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/retail'] }) });
  return render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}>
        <StaffContext.Provider value={{ me: mockMe('admin'), branch }}>{node}</StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
}

function madeReady() {
  // A one-purchase file is ready at once here; the wait for a slower one is the Export sheet's own loop. The PDF comes from the
  // app's own address (GET /exports/{run_id}/file), never from the storage host.
  const create = vi.spyOn(exportsClient, 'create').mockResolvedValue(READY);
  const file = vi.spyOn(api as unknown as { GET: (path: string, init?: unknown) => Promise<unknown> }, 'GET')
    .mockImplementation(async () => ({ data: new Blob(['%PDF'], { type: 'application/pdf' }), response: new Response(null, { status: 200 }) }));
  const fileUrl = vi.spyOn(exportsClient, 'fileUrl');
  return { create, file, fileUrl };
}

describe('For staff in the Export sheet', () => {
  it('is not offered where the screen does not ask for it', () => {
    screenOf(<ExportButton exportKey="retail.export.cash_summary" what="the cash on screen" params={{ from: '2026-12-01' }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('is off at first, says what it leaves out, and sends for_staff only when on', async () => {
    const create = vi.spyOn(exportsClient, 'create').mockResolvedValue({ ...READY, status: 'queued', document_id: null });
    vi.spyOn(exportsClient, 'get').mockResolvedValue({ ...READY, status: 'queued', document_id: null });
    screenOf(<ExportButton exportKey="retail.export.sales" what="the items on screen" staff params={{ level: 'item', from: '2026-12-01' }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    const toggle = screen.getByRole('switch', { name: /For staff/ }) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    expect(screen.getByText(FOR_STAFF_HINT)).toBeTruthy();
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('button', { name: /^PDF/ }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]).toEqual(['retail.export.sales', 'pdf', { level: 'item', from: '2026-12-01', for_staff: 'true' }]);
  });

  it('sends the plain file while the switch is off', async () => {
    const create = vi.spyOn(exportsClient, 'create').mockResolvedValue({ ...READY, status: 'queued', document_id: null });
    vi.spyOn(exportsClient, 'get').mockResolvedValue({ ...READY, status: 'queued', document_id: null });
    screenOf(<ExportButton exportKey="retail.export.restocks" what="the purchases on screen" staff params={{ from: '2026-12-01' }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    fireEvent.click(screen.getByRole('button', { name: /^Excel/ }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]?.[2]).toEqual({ from: '2026-12-01' });
  });
});

describe('Send to staff on one purchase', () => {
  it('makes the PDF for staff of this purchase and the shop on screen, reads it from the app, and shares it at once', async () => {
    const { create, file, fileUrl } = madeReady();
    const share = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { ...navigator, share, canShare: () => true });
    const shop = mockMe('admin').branches?.[1]?.id ?? '';
    screenOf(<SendToStaff purchase={PURCHASE} />, shop);
    fireEvent.click(screen.getByRole('button', { name: 'Send to staff' }));
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]).toEqual(['retail.export.restocks', 'pdf', { purchase_id: PURCHASE.id, for_staff: 'true', branch_id: [shop] }]);
    const shared = (share.mock.calls[0] as unknown as [{ files: File[] }])[0];
    expect(shared.files[0]?.name).toBe(READY.file_name);
    expect(file).toHaveBeenCalledWith('/api/v1/exports/{run_id}/file', { params: { path: { run_id: READY.id } }, parseAs: 'blob' });
    expect(fileUrl).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: SEND_TO_STAFF })).toBeTruthy();
  });

  it('covers every shop when the page is on all of them, and downloads where the browser cannot share files', async () => {
    const { create } = madeReady();
    const page = window.location.href;
    vi.stubGlobal('navigator', { ...navigator, share: undefined, canShare: undefined });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:staff', revokeObjectURL: () => undefined }));
    screenOf(<SendToStaff purchase={PURCHASE} />);
    fireEvent.click(screen.getByRole('button', { name: 'Send to staff' }));
    expect(await screen.findByText(SENT_DOWNLOADED)).toBeTruthy();
    expect(click).toHaveBeenCalled();
    // Downloaded from the file held here: the page is not left (an installed iPhone app would close).
    expect(window.location.href).toBe(page);
    expect(create.mock.calls[0]?.[2]).toEqual({ purchase_id: PURCHASE.id, for_staff: 'true', branch_id: undefined });
  });

  it('turns into Share the PDF when the phone refuses the share after the wait, and that tap shares the same PDF at once', async () => {
    const { create, file } = madeReady();
    const share = vi.fn().mockRejectedValueOnce(Object.assign(new Error('no'), { name: 'NotAllowedError' })).mockResolvedValueOnce(undefined);
    vi.stubGlobal('navigator', { ...navigator, share, canShare: () => true });
    screenOf(<SendToStaff purchase={PURCHASE} />);
    fireEvent.click(screen.getByRole('button', { name: SEND_TO_STAFF }));
    const next = await screen.findByRole('button', { name: SHARE_PDF });
    fireEvent.click(next);
    // Called in the tap itself, before any answer is awaited.
    expect(share).toHaveBeenCalledTimes(2);
    expect(await screen.findByRole('button', { name: SEND_TO_STAFF })).toBeTruthy();
    expect(create).toHaveBeenCalledTimes(1);
    expect(file).toHaveBeenCalledTimes(1);
    // Once shared it is not kept: a selling price may change before the next tap, which makes a new PDF.
    share.mockResolvedValue(undefined);
    // BusyButton's press guard lets go of the last press two tasks after its work.
    await new Promise((r) => setTimeout(r, 50));
    fireEvent.click(screen.getByRole('button', { name: SEND_TO_STAFF }));
    await waitFor(() => expect(share).toHaveBeenCalledTimes(3));
    expect(create).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('stands on the page after Buy stock is saved, and sends every shop of the purchase', async () => {
    const { create } = madeReady();
    vi.stubGlobal('navigator', { ...navigator, share: vi.fn(async () => undefined), canShare: () => true });
    screenOf(<RestockSaved purchase={PURCHASE} context={{ supplierName: 'Test Supplier', before: {} } as never} />, 'b1');
    fireEvent.click(await screen.findByRole('button', { name: SEND_TO_STAFF }));
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0]?.[2]).toEqual({ purchase_id: PURCHASE.id, for_staff: 'true', branch_id: undefined });
  });

  it('says plainly when the server could not give the file', async () => {
    madeReady().file.mockImplementation(async () => ({ data: undefined, error: undefined, response: new Response(null, { status: 500 }) }));
    const share = vi.fn();
    vi.stubGlobal('navigator', { ...navigator, share, canShare: () => true });
    screenOf(<SendToStaff purchase={PURCHASE} />);
    fireEvent.click(screen.getByRole('button', { name: SEND_TO_STAFF }));
    expect(await screen.findByText('Could not read the file.')).toBeTruthy();
    expect(share).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: SEND_TO_STAFF })).toBeTruthy();
  });
});

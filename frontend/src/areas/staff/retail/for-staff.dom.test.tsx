// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Purchase } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { ALL_BRANCHES } from '../../../auth/branch';
import { StaffContext } from '../context';

// Files for staff (issue #1881): the For staff switch of the Export sheet, offered only where asked and off at first, and Send
// to staff on one opened purchase, which makes the PDF for staff of that purchase (and only the shop on screen) and hands it to
// the phone's share options, else downloads it. Fabricated ids, numbers and names.

const { ExportButton, exportsClient, FOR_STAFF_HINT } = await import('../../../app/ui/ExportButton');
const { SendToStaff, SEND_AGAIN, SENT_DOWNLOADED } = await import('./send-to-staff');

const PURCHASE = { id: '00000000-0000-4000-8000-0000000000p1', purchase_no: 'P000001', status: 'posted', lines: [] } as unknown as Purchase;
const READY = { id: 'run-1', export_key: 'retail.export.restocks', format: 'pdf', status: 'ready', document_id: 'doc-1', file_name: 'Test Shop Past purchases for staff.pdf' };

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function screenOf(node: ReactElement, branch: string = ALL_BRANCHES) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}>
      <StaffContext.Provider value={{ me: mockMe('admin'), branch }}>{node}</StaffContext.Provider>
    </QueryClientProvider>,
  );
}

function madeReady() {
  // A one-purchase file is ready at once here; the wait for a slower one is the Export sheet's own loop.
  const create = vi.spyOn(exportsClient, 'create').mockResolvedValue(READY);
  vi.spyOn(exportsClient, 'fileUrl').mockResolvedValue('/files/staff.pdf');
  vi.stubGlobal('fetch', vi.fn(async () => new Response('%PDF', { status: 200, headers: { 'content-type': 'application/pdf' } })));
  return create;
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
  it('makes the PDF for staff of this purchase and the shop on screen, and opens the share options', async () => {
    const create = madeReady();
    const share = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { ...navigator, share, canShare: () => true });
    const shop = mockMe('admin').branches?.[1]?.id ?? '';
    screenOf(<SendToStaff purchase={PURCHASE} />, shop);
    fireEvent.click(screen.getByRole('button', { name: 'Send to staff' }));
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]).toEqual(['retail.export.restocks', 'pdf', { purchase_id: PURCHASE.id, for_staff: 'true', branch_id: [shop] }]);
    const shared = (share.mock.calls[0] as unknown as [{ files: File[] }])[0];
    expect(shared.files[0]?.name).toBe(READY.file_name);
  });

  it('covers every shop when the page is on all of them, and downloads where the browser cannot share files', async () => {
    const create = madeReady();
    vi.stubGlobal('navigator', { ...navigator, share: undefined, canShare: undefined });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:staff', revokeObjectURL: () => undefined }));
    screenOf(<SendToStaff purchase={PURCHASE} />);
    fireEvent.click(screen.getByRole('button', { name: 'Send to staff' }));
    expect(await screen.findByText(SENT_DOWNLOADED)).toBeTruthy();
    expect(click).toHaveBeenCalled();
    expect(create.mock.calls[0]?.[2]).toEqual({ purchase_id: PURCHASE.id, for_staff: 'true', branch_id: undefined });
  });

  it('asks for a second tap when the phone refuses the share after the wait, and shares the same PDF then', async () => {
    const create = madeReady();
    const share = vi.fn().mockRejectedValueOnce(Object.assign(new Error('no'), { name: 'NotAllowedError' })).mockResolvedValueOnce(undefined);
    vi.stubGlobal('navigator', { ...navigator, share, canShare: () => true });
    screenOf(<SendToStaff purchase={PURCHASE} />);
    fireEvent.click(screen.getByRole('button', { name: 'Send to staff' }));
    expect(await screen.findByText(SEND_AGAIN)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send to staff' }));
    await waitFor(() => expect(share).toHaveBeenCalledTimes(2));
    expect(create).toHaveBeenCalledTimes(1);
  });
});

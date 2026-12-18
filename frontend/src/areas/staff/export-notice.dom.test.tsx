// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../api/client';
import { mockMe } from '../../api/retail-mock';

// The in-app notice that Download all my data is ready (issue #1241, ADR-188): shown on any screen but Business set-up once the
// run this browser asked for is ready, with the words of the push and a link to the card; nothing for a run of someone else, a
// failed run, or a person without the permission. Fabricated ids.

const status = { latest: null as Record<string, unknown> | null };
const client = { GET: vi.fn(async () => ({ data: { weekly_email: true, owner: true, ...status }, response: new Response(null, { status: 200 }) })) };

vi.mock('../../api/client', async (original) => ({
  ...(await original<typeof import('../../api/client')>()),
  api: new Proxy({}, { get: (_t, name: string) => (client as Record<string, unknown>)[name] }),
}));
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  Link: ({ children, to, hash, onClick, className }: { children: ReactNode; to: string; hash?: string; onClick?: () => void; className?: string }) => (
    <a href={`${to}#${hash ?? ''}`} className={className} onClick={(e) => { e.preventDefault(); onClick?.(); }}>{children}</a>
  ),
}));

const { ExportReadyNotice, markExportPending, pendingExport, takeSaveOnOpen, NOTICE_WORDS } = await import('./export-notice');

const allowed = { ...mockMe('admin'), permissions: ['core.data_export.run'] } as Me;
const READY = { id: 'run-1', status: 'ready', document_id: 'doc-1', expired: false };

function show(me: Me, pathname = '/staff/retail/sale') {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ExportReadyNotice me={me} pathname={pathname} />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  status.latest = null;
  localStorage.clear();
  sessionStorage.clear();
});

describe('the Excel file ready notice', () => {
  it('says the file is ready on another screen and links the card, which then saves it at once', async () => {
    markExportPending('run-1');
    status.latest = { ...READY };
    show(allowed);
    const notice = await screen.findByTestId('export-ready-notice');
    expect(notice.textContent).toContain(NOTICE_WORDS);
    expect(NOTICE_WORDS).toBe('Your Excel file is ready. Tap to save.');
    const link = screen.getByRole('link', { name: 'Save to my phone' });
    expect(link.getAttribute('href')).toBe('/staff/setup#your-data');
    fireEvent.click(link);
    expect(pendingExport()).toBeNull();
    expect(takeSaveOnOpen('run-1')).toBe(true);
    expect(takeSaveOnOpen('run-1')).toBe(false);
  });

  it('says nothing while it builds, on Business set-up itself, or after Not now', async () => {
    markExportPending('run-1');
    status.latest = { id: 'run-1', status: 'running', document_id: null, expired: false };
    show(allowed);
    await waitFor(() => expect(client.GET).toHaveBeenCalled());
    expect(screen.queryByTestId('export-ready-notice')).toBeNull();
    cleanup();
    status.latest = { ...READY };
    show(allowed, '/staff/setup');
    await waitFor(() => expect(client.GET).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId('export-ready-notice')).toBeNull();
    cleanup();
    show(allowed);
    fireEvent.click(await screen.findByRole('button', { name: 'Not now' }));
    expect(screen.queryByTestId('export-ready-notice')).toBeNull();
    expect(pendingExport()).toBeNull();
  });

  it('drops a run that is not the caller\'s newest or that failed, and asks nothing with no run kept', async () => {
    markExportPending('run-of-someone-else');
    status.latest = { ...READY };
    show(allowed);
    await waitFor(() => expect(pendingExport()).toBeNull());
    expect(screen.queryByTestId('export-ready-notice')).toBeNull();
    cleanup();
    markExportPending('run-1');
    status.latest = { id: 'run-1', status: 'failed', document_id: null, expired: false, error: 'timeout' };
    show(allowed);
    await waitFor(() => expect(pendingExport()).toBeNull());
    cleanup();
    vi.clearAllMocks();
    show(allowed);
    expect(client.GET).not.toHaveBeenCalled();
  });

  it('is never drawn for someone without core.data_export.run', async () => {
    markExportPending('run-1');
    status.latest = { ...READY };
    show({ ...allowed, permissions: [] } as Me);
    expect(screen.queryByTestId('export-ready-notice')).toBeNull();
    expect(client.GET).not.toHaveBeenCalled();
  });
});

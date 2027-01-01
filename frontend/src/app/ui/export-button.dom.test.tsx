// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The Export button of every report and list (issue #1243, ADR-196): one small icon opens a sheet with Excel and PDF; the
// request carries the level and filters on screen, with an Idempotency-Key; a file ready while the sheet waits downloads by
// itself under the name the server gives it. Fabricated ids, names and dates.

const RUN = '00000000-0000-4000-8000-0000000000e1';
const DOC = '00000000-0000-4000-8000-0000000000d1';
const NAME = 'Test Business Sales Test Shop 2026 (exported 18 Dec 2026).xlsx';
let ready = false;
const run = () => ({
  id: RUN,
  export_key: 'retail.export.sales',
  format: 'xlsx',
  status: ready ? 'ready' : 'queued',
  document_id: ready ? DOC : null,
  file_name: NAME,
  notifies: false,
  expired: false,
  error: null,
});
const client = {
  GET: vi.fn(async () => ({ data: run(), response: new Response(null, { status: 200 }) })),
  POST: vi.fn(async (path: string) =>
    path === '/api/v1/exports'
      ? { data: run(), response: new Response(null, { status: 202 }) }
      : { data: { url: '/files/sales.xlsx' }, response: new Response(null, { status: 200 }) },
  ),
};

vi.mock('../../api/client', async (original) => ({
  ...(await original<typeof import('../../api/client')>()),
  api: new Proxy({}, { get: (_t, name: string) => (client as Record<string, unknown>)[name] }),
}));

const { ExportButton, WAIT_MS, aboutExport, exportParams, stepOf } = await import('./ExportButton');

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  ready = false;
});

describe('the Export button', () => {
  it('names every filter the file has, one it does not know among them, and the search', () => {
    const id = '00000000-0000-4000-8000-0000000000a1';
    expect(aboutExport('the sales on screen', { level: 'day', branch_id: ['b1'], from: '2026-12-01', to: '2026-12-21', buyer: 'Test', payment_method: 'mobile_money', seller_id: id, item_id: undefined }, 'Test Shop One'))
      .toBe('Sales, search "Test", payment method mobile money, one salesperson, Test Shop One, 1 Dec to 21 Dec 2026');
    expect(aboutExport('the payments on screen', { q: '', status: 'reversed' }, undefined)).toBe('Payments, only reversed');
    expect(aboutExport('the invoices on screen', { open_only: 'true' }, undefined)).toBe('Invoices, only what is still owed');
    expect(aboutExport('the items on screen', { active: 'false', category_id: id }, undefined)).toBe('Items, only deleted items, one category');
    expect(aboutExport('the list on screen', { zone_id: id, colour: 'red' }, undefined)).toBe('List, one zone, colour red');
    expect(aboutExport('the margins on screen', { target_bp: 2000, sort: 'owed', level: 'month' }, 'All shops')).toBe('Margins, All shops');
  });

  it('says in one line what the file holds: the list, the shop and the days, each only where there is one', () => {
    expect(aboutExport('the items on screen, every one', { q: 'x' }, undefined)).toBe('Items, every one, search "x"');
    expect(aboutExport('the sales on screen', { from: '', to: '2026-12-21' }, 'Test Shop One')).toBe('Sales, Test Shop One, Every day up to 21 Dec 2026');
    expect(aboutExport('the day on screen, every shop and list', { date: '2026-12-21' }, undefined)).toBe('Day, every shop and list, 21 Dec 2026');
  });

  it('sends the level and filters on screen, then downloads the ready file by itself', async () => {
    const assign = vi.fn();
    Object.defineProperty(window, 'location', { value: { ...window.location, assign, search: '' }, writable: true });
    render(<ExportButton exportKey="retail.export.sales" what="the sales on screen" params={{ level: 'month', branch_id: ['b1'], from: '2026-01-01', to: '2026-12-31', buyer: '' }} />);

    // Issue #1876: the button says its word beside the sign.
    expect(screen.getByRole('button', { name: 'Export' }).textContent).toBe('Export');
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    expect(screen.getByText('Sales, 1 Jan to 31 Dec 2026')).toBeTruthy();
    ready = true;
    fireEvent.click(screen.getByRole('button', { name: /^Excel/ }));

    await waitFor(() => expect(client.POST).toHaveBeenCalledWith('/api/v1/exports', expect.anything()));
    const [, init] = client.POST.mock.calls[0] as unknown as [string, { params: { header: Record<string, string> }; body: Record<string, unknown> }];
    expect(init.params.header['Idempotency-Key']).toMatch(/^export-/);
    // Nothing empty travels: the screen's empty buyer search is left out.
    expect(init.body).toEqual({ export_key: 'retail.export.sales', format: 'xlsx', params: { level: 'month', branch_id: ['b1'], from: '2026-01-01', to: '2026-12-31' } });

    await waitFor(() => expect(assign).toHaveBeenCalledWith('/files/sales.xlsx'));
    expect(screen.getByText(`Your file is ready: ${NAME}`)).toBeTruthy();
  });

  it('opens the file a notice named once, then takes ?export= out of the address so a remount does not open it again', async () => {
    const assign = vi.fn();
    const loc = { ...window.location, assign, pathname: '/retail/expenses', search: `?export=${RUN}&level=month`, hash: '' };
    Object.defineProperty(window, 'location', { value: loc, writable: true });
    const replaceState = vi.spyOn(window.history, 'replaceState').mockImplementation((_state, _title, url) => {
      loc.search = new URL(String(url), 'http://test.invalid').search;
    });
    ready = true;
    // The notice's export is the button's own (retail.export.sales), as a notice opens the screen it was asked from.
    const props = { exportKey: 'retail.export.sales', what: 'the sales on screen', params: {} };

    const first = render(<ExportButton {...props} />);
    await waitFor(() => expect(screen.getByText(`Your file is ready: ${NAME}`)).toBeTruthy());
    // Taken out before the sheet opens (it opens once the run is known to be this button's), keeping the rest of the address.
    expect(replaceState).toHaveBeenCalledWith(null, '', '/retail/expenses?level=month');
    expect(loc.search).toBe('?level=month');
    // A file opened from a notice waits for a tap rather than downloading by itself.
    expect(assign).not.toHaveBeenCalled();

    // A new expense re-keys the list and remounts the button: the sheet stays shut.
    first.unmount();
    render(<ExportButton {...props} />);
    expect(screen.queryByText(/Your file is ready/)).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(client.GET).toHaveBeenCalledTimes(1);
    replaceState.mockRestore();
  });

  it('leaves a notice for another Export of the same page to that Export (issue #1243 slice 2)', async () => {
    const loc = { ...window.location, assign: vi.fn(), pathname: '/staff/retail/evaluation', search: `?export=${RUN}`, hash: '' };
    Object.defineProperty(window, 'location', { value: loc, writable: true });
    const replaceState = vi.spyOn(window.history, 'replaceState').mockImplementation(() => undefined);
    ready = true;
    // The notice names retail.export.sales; this page's button is the profit's.
    render(<ExportButton exportKey="retail.export.profit" what="the profit on screen" params={{}} />);
    await waitFor(() => expect(client.GET).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByText(/Your file is ready/)).toBeNull();
    replaceState.mockRestore();
  });

  it('says a gone file once on a page with two Exports (issue #1243 slice 2)', async () => {
    const GONE = '00000000-0000-4000-8000-0000000000e9';
    const loc = { ...window.location, assign: vi.fn(), pathname: '/staff/retail/evaluation', search: `?export=${GONE}`, hash: '' };
    Object.defineProperty(window, 'location', { value: loc, writable: true });
    const replaceState = vi.spyOn(window.history, 'replaceState').mockImplementation(() => undefined);
    client.GET.mockImplementationOnce(async () => ({ data: undefined, error: { detail: 'Not found' }, response: new Response(null, { status: 404 }) }) as never);
    client.GET.mockImplementationOnce(async () => ({ data: undefined, error: { detail: 'Not found' }, response: new Response(null, { status: 404 }) }) as never);
    render(
      <>
        <ExportButton exportKey="retail.export.profit" what="the profit on screen" params={{}} />
        <ExportButton exportKey="retail.export.item_by_shop" what="the items by shop on screen" params={{}} />
      </>,
    );
    await waitFor(() => expect(screen.getAllByText('That file is no longer here. Export it again.')).toHaveLength(1));
    expect(client.GET).toHaveBeenCalledTimes(2);
    replaceState.mockRestore();
  });

  it('says another failure than a gone file in its own words, once, and forgets the notice when the page goes', async () => {
    const DOWN = '00000000-0000-4000-8000-0000000000e8';
    const loc = { ...window.location, assign: vi.fn(), pathname: '/staff/retail/evaluation', search: `?export=${DOWN}`, hash: '' };
    Object.defineProperty(window, 'location', { value: loc, writable: true });
    const replaceState = vi.spyOn(window.history, 'replaceState').mockImplementation(() => undefined);
    const failing = async () => ({ data: undefined, error: { detail: 'The server is busy.' }, response: new Response(null, { status: 503 }) }) as never;
    client.GET.mockImplementationOnce(failing).mockImplementationOnce(failing);
    const page = render(
      <>
        <ExportButton exportKey="retail.export.profit" what="the profit on screen" params={{}} />
        <ExportButton exportKey="retail.export.item_by_shop" what="the items by shop on screen" params={{}} />
      </>,
    );
    await waitFor(() => expect(screen.getAllByText('The server is busy.')).toHaveLength(1));
    expect(screen.queryByText(/no longer here/)).toBeNull();
    page.unmount();
    // The page opened again from the same notice: its claim went with the old page, so it is said again.
    client.GET.mockImplementationOnce(failing);
    render(<ExportButton exportKey="retail.export.profit" what="the profit on screen" params={{}} />);
    await waitFor(() => expect(screen.getAllByText('The server is busy.')).toHaveLength(1));
    replaceState.mockRestore();
  });

  it('says a file still being made after the wait is on its way, and a failure in words', () => {
    const queued = { ...run(), status: 'queued' };
    expect(stepOf(null, 0)).toBe('choose');
    expect(stepOf(queued, 1_000)).toBe('making');
    expect(stepOf(queued, WAIT_MS)).toBe('later');
    expect(stepOf({ ...queued, status: 'ready', document_id: DOC }, 0)).toBe('ready');
    expect(stepOf({ ...queued, status: 'ready', document_id: DOC, expired: true }, 0)).toBe('failed');
    expect(stepOf({ ...queued, status: 'failed', error: 'report_too_large' }, 0)).toBe('failed');
  });

  it('leaves out every empty filter', () => {
    expect(exportParams({ level: undefined, branch_id: [], from: '2026-12-01', query: '', negative_only: undefined, category_id: 'c1' }))
      .toEqual({ from: '2026-12-01', category_id: 'c1' });
  });
});

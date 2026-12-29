// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DoneToast, doneToasts } from './retail/toast';

// "Download all my data", the Your data section of Business set-up (issue #334 step 1, ADR-074; issue #1241, ADR-188): one
// primary action at a time (Get my data in Excel, then Preparing your Excel file, about N seconds, then Save to my phone, saved by
// itself when this page watched the build), the last file with its date and size, an up-to-date file served with no new build,
// and the weekly email switch. Fabricated ids and dates.

const DOC = '00000000-0000-4000-8000-0000000000d1';
const status = {
  weekly_email: true,
  owner: true,
  last_export_at: '2026-10-05T03:10:00Z',
  last_emailed_at: null as string | null,
  latest: null as Record<string, unknown> | null,
  last_weekly: null as Record<string, unknown> | null,
  last_file: null as Record<string, unknown> | null,
  last_file_up_to_date: null as boolean | null,
  estimate_seconds: 30,
};
let posted: Record<string, unknown> = { id: 'run-1', status: 'queued' };
const client = {
  GET: vi.fn(async () => ({ data: { ...status }, response: new Response(null, { status: 200 }) })),
  POST: vi.fn(async (path: string) =>
    path === '/api/v1/data-export/runs'
      ? { data: { ...posted }, response: new Response(null, { status: posted.status === 'ready' ? 200 : 202 }) }
      : { data: { url: '/files/workbook' }, response: new Response(null, { status: 200 }) },
  ),
  PUT: vi.fn(async (_path: string, init: { body: { weekly_email: boolean } }) => {
    status.weekly_email = init.body.weekly_email;
    return { data: { ...status }, response: new Response(null, { status: 200 }) };
  }),
};

vi.mock('../../api/client', async (original) => ({
  ...(await original<typeof import('../../api/client')>()),
  api: new Proxy({}, { get: (_t, name: string) => (client as Record<string, unknown>)[name] }),
}));

const { DataExportCard, estimateText, exportWording, sizeText, weeklyResultText, when } = await import('./data-export');

let current: QueryClient | null = null;
const queryClientOf = () => current as QueryClient;

function show() {
  const queryClient = new QueryClient({ mutationCache: doneToasts(), defaultOptions: { queries: { retry: false } } });
  current = queryClient;
  render(
    <QueryClientProvider client={queryClient}>
      <DataExportCard />
      <DoneToast />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  status.weekly_email = true;
  status.owner = true;
  status.latest = null;
  status.last_weekly = null;
  status.last_file = null;
  status.last_file_up_to_date = null;
  status.estimate_seconds = 30;
  posted = { id: 'run-1', status: 'queued' };
  window.localStorage.clear();
  window.sessionStorage.clear();
});

const READY = {
  id: 'run-1',
  params: { period: 'this_month' },
  status: 'ready',
  document_id: DOC,
  expired: false,
  requested_at: '2026-10-05T03:09:00Z',
  finished_at: '2026-10-05T03:10:00Z',
  expires_at: '2026-11-04T03:10:00Z',
  size_bytes: 2_516_582,
};

function spyOnAssign() {
  const assign = vi.fn();
  Object.defineProperty(window, 'location', { value: { ...window.location, assign }, configurable: true });
  return assign;
}

describe('the Download all my data card (ADR-188)', () => {
  it('idle: one primary button, Get my data in Excel, which asks with an Idempotency-Key and remembers the run', async () => {
    show();
    const get = await screen.findByRole('button', { name: 'Get my data in Excel' });
    expect(get.className).toContain('btn-primary');
    expect(screen.queryByRole('button', { name: 'Save to my phone' })).toBeNull();
    fireEvent.click(get);
    await waitFor(() => expect(client.POST).toHaveBeenCalled());
    const [path, init] = client.POST.mock.calls[0] as unknown as [string, { params: { header: Record<string, string>; query?: unknown } }];
    expect(path).toBe('/api/v1/data-export/runs');
    expect(init.params.header['Idempotency-Key']).toMatch(/^data-export-/);
    expect(init.params.query).toEqual({ period: 'this_month' });
    expect(window.localStorage.getItem('bms.dataExport.pending')).toBe('run-1');
  });

  it('preparing: says about how long from the last build, with no button and no spinner over the card', async () => {
    status.latest = { id: 'run-1', status: 'running', document_id: null, expired: false };
    status.estimate_seconds = 42;
    show();
    expect((await screen.findByTestId('data-export-preparing')).textContent).toMatch(/^Preparing your Excel file, about 42 seconds\./);
    expect(screen.queryByRole('button', { name: 'Get my data in Excel' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save to my phone' })).toBeNull();
  });

  it('ready with auto-save: a build watched on this page starts the save by itself, then shows Save to my phone', async () => {
    const assign = spyOnAssign();
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Get my data in Excel' }));
    await waitFor(() => expect(client.POST).toHaveBeenCalledTimes(1));
    status.latest = { ...READY };
    status.last_file = { ...READY };
    status.last_file_up_to_date = true;
    await act(() => queryClientOf().invalidateQueries());
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/files/workbook'));
    expect(client.POST.mock.calls[1]?.[0]).toBe('/api/v1/documents/{document_id}/download-url');
    expect(await screen.findByRole('button', { name: 'Save to my phone' })).toBeTruthy();
    expect(window.localStorage.getItem('bms.dataExport.pending')).toBeNull();
  });

  it('a ready file found on arrival is not saved by itself, and shows its date and size', async () => {
    const assign = spyOnAssign();
    status.latest = { ...READY };
    status.last_file = { ...READY };
    status.last_file_up_to_date = true;
    show();
    const save = await screen.findByRole('button', { name: 'Save to my phone' });
    expect(save.className).toContain('btn-primary');
    expect(assign).not.toHaveBeenCalled();
    expect(screen.getByTestId('data-export-last-file').textContent).toMatch(/^Last file: this month, 5 Oct 2026,? 06:10, 2\.4 MB, kept until/);
    fireEvent.click(save);
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/files/workbook'));
  });

  it('failed: says why in plain words and offers Get my data in Excel again', async () => {
    status.latest = { id: 'run-1', status: 'failed', document_id: null, expired: false, error: 'timeout' };
    show();
    expect((await screen.findByRole('alert')).textContent).toContain('took too long');
    expect(screen.getByRole('button', { name: 'Get my data in Excel' })).toBeTruthy();
  });
});

describe('an up-to-date file is reused (ADR-188)', () => {
  it('up to date: says so, Save to my phone serves it with no new build, and Make a fresh one forces one', async () => {
    const assign = spyOnAssign();
    status.latest = { ...READY };
    status.last_file = { ...READY };
    status.last_file_up_to_date = true;
    show();
    expect((await screen.findByTestId('data-export-state')).textContent).toMatch(/^Your Excel file from 5 Oct 2026,? 06:10 is up to date\.$/);
    fireEvent.click(screen.getByRole('button', { name: 'Save to my phone' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/files/workbook'));
    expect(client.POST.mock.calls.map((c) => c[0])).not.toContain('/api/v1/data-export/runs');
    fireEvent.click(screen.getByRole('button', { name: 'Make a fresh one' }));
    await waitFor(() => expect(client.POST.mock.calls.map((c) => c[0])).toContain('/api/v1/data-export/runs'));
    const call = client.POST.mock.calls.find((c) => c[0] === '/api/v1/data-export/runs') as unknown as [string, { params: { query?: { fresh?: boolean; period?: string } } }];
    expect(call[1].params.query).toEqual({ period: 'this_month', fresh: true });
  });

  it('changed: says the data changed since the file, and the primary button makes a new file', async () => {
    status.latest = { ...READY };
    status.last_file = { ...READY };
    status.last_file_up_to_date = false;
    show();
    expect((await screen.findByTestId('data-export-state')).textContent).toMatch(/^Your data changed since 5 Oct 2026,? 06:10\.$/);
    const get = screen.getByRole('button', { name: 'Get my data in Excel' });
    expect(get.className).toContain('btn-primary');
    expect(screen.queryByRole('button', { name: 'Save to my phone' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Save this older file' }).className).not.toContain('btn-primary');
  });

  it('a request answered with the up-to-date file saves it at once instead of waiting for a build', async () => {
    const assign = spyOnAssign();
    posted = { ...READY };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Get my data in Excel' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/files/workbook'));
    expect(window.localStorage.getItem('bms.dataExport.pending')).toBeNull();
  });
});

describe('the period (ADR-202)', () => {
  const choose = async (code: string) => fireEvent.change(await screen.findByLabelText('Period'), { target: { value: code } });

  it('offers four periods, this month first, and asks for the chosen one', async () => {
    show();
    const select = (await screen.findByLabelText('Period')) as HTMLSelectElement;
    expect(select.value).toBe('this_month');
    expect([...select.options].map((o) => o.text)).toEqual(['This month', 'Last month', 'This year', 'All time']);
    expect(screen.getByText('Stock and lists are always as they are today.')).toBeTruthy();
    await choose('last_month');
    fireEvent.click(screen.getByRole('button', { name: 'Get my data in Excel' }));
    await waitFor(() => expect(client.POST).toHaveBeenCalled());
    const [, init] = client.POST.mock.calls[0] as unknown as [string, { params: { query: unknown } }];
    expect(init.params.query).toEqual({ period: 'last_month' });
  });

  it('an up-to-date file of another period is not offered as the answer, but can still be saved', async () => {
    const assign = spyOnAssign();
    status.latest = { ...READY };
    status.last_file = { ...READY };
    status.last_file_up_to_date = true;
    show();
    expect(await screen.findByRole('button', { name: 'Save to my phone' })).toBeTruthy();
    await choose('this_year');
    expect(screen.queryByRole('button', { name: 'Save to my phone' })).toBeNull();
    expect(screen.queryByTestId('data-export-state')).toBeNull();
    expect(screen.getByRole('button', { name: 'Get my data in Excel' }).className).toContain('btn-primary');
    fireEvent.click(screen.getByRole('button', { name: 'Save this file' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/files/workbook'));
  });

  it('a file from before the periods counts as all time', async () => {
    status.latest = { ...READY, params: {} };
    status.last_file = { ...READY, params: {} };
    status.last_file_up_to_date = true;
    show();
    expect((await screen.findByTestId('data-export-last-file')).textContent).toMatch(/^Last file: all time, /);
    expect(screen.getByRole('button', { name: 'Get my data in Excel' })).toBeTruthy();
    await choose('all_time');
    expect(screen.getByRole('button', { name: 'Save to my phone' })).toBeTruthy();
  });
});

describe('the sizes and the estimate', () => {
  it('writes a size in KB or MB and the estimate in seconds or minutes', () => {
    expect(sizeText(2048)).toBe('2 KB');
    expect(sizeText(2_516_582)).toBe('2.4 MB');
    expect(estimateText(42)).toBe('about 42 seconds');
    expect(estimateText(undefined)).toBe('about 30 seconds');
    expect(estimateText(200)).toBe('about 3 minutes');
  });

  it('names only the tables of the modules the business has on', () => {
    expect(exportWording(['retail'])).not.toContain('loans');
    expect(exportWording(['lending'])).toBe('members, loans, repayments and arrears');
    expect(exportWording(undefined)).toContain('sales');
    expect(exportWording(undefined)).toContain('loans');
  });

  it('switches the weekly email off', async () => {
    show();
    const box = (await screen.findByRole('checkbox')) as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    await waitFor(() => expect(client.PUT).toHaveBeenCalledWith('/api/v1/data-export/settings', { body: { weekly_email: false } }));
    expect(await screen.findByText('Weekly email off')).toBeTruthy();
    expect(screen.queryByText('The weekly email is off.')).toBeNull();
  });
});

describe('the last weekly copy (ADR-187)', () => {
  it('says when the last weekly copy was sent', async () => {
    // 23:40 UTC on 13 December is 02:40 on 14 December in Kampala.
    status.last_weekly = { week_of: '2026-12-14', status: 'emailed', reason: null, attached: true, finished_at: '2026-12-13T23:40:55Z' };
    show();
    const line = await screen.findByTestId('data-export-last-weekly');
    expect(line.textContent).toBe('Last weekly copy: sent 14 Dec.');
  });

  it('says why the last weekly copy was not sent, in plain words, and where to get one', async () => {
    status.last_weekly = {
      week_of: '2026-12-14',
      status: 'failed',
      reason: 'not_on_staging_allowlist',
      attached: null,
      finished_at: '2026-12-13T23:40:55Z',
    };
    show();
    const line = await screen.findByTestId('data-export-last-weekly');
    expect(line.textContent).toBe(
      'Last weekly copy: not sent 14 Dec: this test server only emails the addresses on its list. Use Get my data in Excel above to get a copy.',
    );
    expect(line.textContent).not.toContain('not_on_staging_allowlist');
  });

  it('says never before the first week ends', async () => {
    show();
    expect((await screen.findByTestId('data-export-last-weekly')).textContent).toBe('Last weekly copy: never.');
  });

  it('turns each reason code into words, with a fallback for codes it does not know', () => {
    const failed = (reason: string) =>
      weeklyResultText({ week_of: '2026-12-14', status: 'failed', reason, attached: null, finished_at: null }, 'Africa/Kampala');
    expect(failed('smtp_timeout')).toBe('not sent: the email server did not answer in time');
    expect(failed('smtp_rejected_550')).toBe('not sent: the email server refused it');
    expect(failed('email_failed')).toBe('not sent: the email could not be sent');
    // A date that cannot be read is left out (issue #1699).
    expect(weeklyResultText({ week_of: '2026-12-14', status: 'emailed', reason: null, attached: true, finished_at: 'soon' })).toBe('sent');
    expect(
      weeklyResultText(
        { week_of: '2026-12-14', status: 'emailed', reason: null, attached: false, finished_at: '2026-12-13T23:40:55Z' },
        'Africa/Kampala',
      ),
    ).toBe('sent 14 Dec as a link');
    expect(weeklyResultText(null)).toBe('never');
  });
});

describe('the weekly switch', () => {
  it('is the Owner\'s alone: another administrator sees it but cannot change it', async () => {
    status.owner = false;
    show();
    const box = (await screen.findByRole('checkbox')) as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect(box.disabled).toBe(true);
    expect(screen.getByText(/Only the Owner of the business can switch the weekly email/)).toBeTruthy();
  });
});

describe('when', () => {
  it('writes a moment in the business time zone, whatever the device says', () => {
    // 22:30 UTC on 7 October is 01:30 on 8 October in Kampala.
    expect(when('2026-10-07T22:30:00Z', 'Africa/Kampala')).toMatch(/^8 Oct 2026,? 01:30$/);
    expect(when('2026-10-07T22:30:00Z', 'UTC')).toMatch(/^7 Oct 2026,? 22:30$/);
    expect(when(null, 'Africa/Kampala')).toBe('never');
  });
});

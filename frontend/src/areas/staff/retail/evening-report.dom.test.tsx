// @vitest-environment jsdom
import { says } from '../../../components/amounts-test-kit';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { evening, type EveningSettings } from '../../../api/evening';
import { businessToday } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { router as appRouter } from '../../../app/router';
import { StaffContext } from '../context';
import { EVENING_SAMPLE } from './evening-test-data';

// The Evening report page and its settings card (issue #1144, FR-RET-121, ADR-170): a report only, the same figures and words
// as the WhatsApp picture, and the owner's choices with the operator's switch. Fabricated data only.

vi.setConfig({ testTimeout: 20000 });

const { EveningReportPage } = await import('./evening-report');
const { EveningSettingsForm } = await import('./evening-settings');

// Live by default: no What to look at lines, and the time a copy was sent; the copy itself when asked for.
const LIVE = { ...EVENING_SAMPLE, ai_lines: [], sent_at: undefined, sent_copy_at: EVENING_SAMPLE.sent_at };
const report = vi.fn(async (_date?: string, asSent?: boolean) => (asSent ? EVENING_SAMPLE : LIVE));
const picture = vi.fn(async () => new Blob(['png'], { type: 'image/png' }));

beforeEach(() => {
  report.mockClear();
  picture.mockClear();
  Object.assign(evening, { report, picture });
});

afterEach(() => cleanup());

// An administrator of a business the operator opened the report for (the retail capability evening_report in /me).
const base0 = mockMe('admin');
const admin = { ...base0, module_capabilities: { ...base0.module_capabilities, retail: [...(base0.module_capabilities?.retail ?? []), 'evening_report'] } };

let lastClient: QueryClient | null = null;
let lastRouter: { state: { location: { pathname: string } } } | null = null;

function openPage(me = admin) {
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/retail/evening-report'] }) });
  lastRouter = router;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  lastClient = client;
  return render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={client}>
        <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? null }}>
          <EveningReportPage />
        </StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
}

describe('the Evening report page', () => {
  it('says what was sold at each price list beside the total, only when something was (issue #1817)', async () => {
    report.mockResolvedValueOnce({ ...LIVE, sold_at_lists: [{ name: 'Wholesale', sales_minor: 48_000 }] });
    openPage();
    const label = await screen.findByText('Wholesale sales');
    expect(label.closest('.key-figure-row')?.textContent).toContain('UGX 48,000');
    cleanup();
    openPage();
    await screen.findByText('Top items');
    expect(screen.queryByText('Wholesale sales')).toBeNull();
  });

  it('says No sales yet today for an answer just read, and Not known yet once a newer read failed (issue #1410)', async () => {
    const none = { ...LIVE, business_date: businessToday(), total: { ...LIVE.total, sales_minor: 0, sale_count: 0 }, sent_copy_at: undefined };
    report.mockResolvedValueOnce(none as never);
    openPage();
    expect(await screen.findByText('No sales yet today')).toBeTruthy();
    report.mockRejectedValueOnce(new Error('Test failure of the read'));
    await act(async () => { await lastClient?.refetchQueries(); });
    expect(await screen.findByText('Not known yet')).toBeTruthy();
    expect(screen.getByText(/^No sales when this was read, at /)).toBeTruthy();
    expect(screen.queryByText('No sales yet today')).toBeNull();
  });

  it('shows the live figures as the picture does: sales first, the changes in words, every shop', async () => {
    const { container } = openPage();
    expect(await screen.findByText('UGX 1,730,000')).toBeTruthy();
    expect(screen.getByText(says('6% more than Monday, UGX 1,635,000'))).toBeTruthy();
    expect(screen.getByText(says('18% less than last Tuesday, UGX 2,100,000'))).toBeTruthy();
    expect(screen.getByText(says('40% less than last Tuesday, UGX 800,000'))).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'What to look at' })).toBeNull();
    expect(screen.getByText('Town Shop')).toBeTruthy();
    expect(screen.getByText('Market Shop')).toBeTruthy();
    expect(screen.getByText('Sale S000412 cancelled at 14:05')).toBeTruthy();
    // Issue #1340: a count and its unit read as a sentence does, plural or singular, never "12 bag".
    expect(screen.getByText('Sold 12 bags')).toBeTruthy();
    expect(screen.getByText('Sold 8 pieces')).toBeTruthy();
    // A short code the unit list does not know stays as the shop typed it (review of #1208).
    expect(screen.getByText('40 m left at Town Shop')).toBeTruthy();
    // A report page only (ADR-170 decision 8): no form on it.
    expect(container.querySelector('form')).toBeNull();
    expect(report).toHaveBeenCalledTimes(1);
    expect(report.mock.calls[0]?.[1]).toBeFalsy();
  });

  it('shows the copy sent, with its What to look at lines, when As sent is chosen', async () => {
    openPage();
    const which = await screen.findByRole('radiogroup', { name: 'Which figures' });
    fireEvent.click(within(which).getByRole('radio', { name: 'As sent at 21:30' }));
    const notes = await screen.findByRole('region', { name: 'What to look at' });
    expect(within(notes).getByText('At the usual pace, Cable 2.5mm at Town Shop will last about 2 days.')).toBeTruthy();
    expect(within(notes).queryByText(/AI/)).toBeNull();
    expect(report.mock.calls.some((c) => c[1] === true)).toBe(true);
  });

  it('opens the day an evening message links to, as sent, and forgets the link (issue #1307)', async () => {
    const openLink = vi.fn(async () => EVENING_SAMPLE.business_date);
    Object.assign(evening, { openLink });
    window.sessionStorage.setItem('bms.evening-link', 'A'.repeat(43));
    openPage();
    const notes = await screen.findByRole('region', { name: 'What to look at' });
    expect(within(notes).getByText('At the usual pace, Cable 2.5mm at Town Shop will last about 2 days.')).toBeTruthy();
    expect(openLink).toHaveBeenCalledWith('A'.repeat(43));
    expect(report.mock.calls.some((c) => c[0] === EVENING_SAMPLE.business_date && c[1] === true)).toBe(true);
    expect(window.sessionStorage.getItem('bms.evening-link')).toBeNull();
  });

  it('keeps the link through a failed try and forgets it once the server settles it (issue #1313)', async () => {
    const { RetailError } = await import('../../../api/retail');
    const openLink = vi.fn(async (): Promise<string> => {
      throw new RetailError('Something went wrong on our side.', 503);
    });
    Object.assign(evening, { openLink });
    window.sessionStorage.setItem('bms.evening-link', 'B'.repeat(43));
    openPage();
    await vi.waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Something went wrong'), { timeout: 10000 });
    expect(openLink.mock.calls.length).toBeGreaterThan(1);
    expect(window.sessionStorage.getItem('bms.evening-link')).toBe('B'.repeat(43));
    cleanup();

    openLink.mockImplementation(async () => {
      throw new RetailError('This link has expired', 410, 'evening_link_expired');
    });
    openLink.mockClear();
    openPage();
    await vi.waitFor(() => expect(screen.getByText('This link has expired')).toBeTruthy());
    expect(openLink).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem('bms.evening-link')).toBeNull();
  });

  it('sends someone who is not the owner to their own layout, not the owner-only page, and forgets the link (issue #1314)', async () => {
    const openLink = vi.fn(async () => EVENING_SAMPLE.business_date);
    Object.assign(evening, { openLink });
    // A seller: no profit access, so the page is not theirs; the server is never asked about the link.
    const seller = { ...mockMe('sales'), module_capabilities: admin.module_capabilities };
    window.sessionStorage.setItem('bms.evening-link', 'C'.repeat(43));
    openPage(seller);
    await vi.waitFor(() => expect(window.sessionStorage.getItem('bms.evening-link')).toBeNull());
    await vi.waitFor(() => expect(lastRouter?.state.location.pathname).toMatch(/^\/staff(\/retail)?$/));
    expect(openLink).not.toHaveBeenCalled();
    cleanup();

    // Profit in one shop only: the server answers 403, and the same happens.
    const { RetailError } = await import('../../../api/retail');
    openLink.mockImplementation(async () => {
      throw new RetailError('Only the owner can open this report.', 403, 'evening_report_owner_only');
    });
    window.sessionStorage.setItem('bms.evening-link', 'D'.repeat(43));
    openPage();
    await vi.waitFor(() => expect(lastRouter?.state.location.pathname).toMatch(/^\/staff(\/retail)?$/));
    expect(window.sessionStorage.getItem('bms.evening-link')).toBeNull();
  });

  it('offers Export of the day on screen', async () => {
    openPage();
    expect(await screen.findByRole('button', { name: 'Export' })).toBeTruthy();
  });

  it('hands the picture of the chosen day to Share picture', async () => {
    openPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Share picture' }));
    await vi.waitFor(() => expect(picture).toHaveBeenCalledTimes(1));
    expect((picture.mock.calls[0] as unknown[])[1]).toBe('png');
  });
});

const base: EveningSettings = {
  allowed: true, enabled: false, send_at: '21:30', phones: [], ai_lines: false, version: 0,
};
const branches = [{ id: 'b1', name: 'Town Shop' }, { id: 'b2', name: 'Market Shop' }];

function openForm(settings: EveningSettings, onSave = vi.fn()) {
  render(<EveningSettingsForm settings={settings} branches={branches} onSave={onSave} />);
  return onSave;
}

const on = () => fireEvent.click(within(screen.getByRole('group', { name: 'Send it every evening' })).getByRole('radio', { name: 'On' }));
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save evening report' }));

describe('the evening report settings', () => {
  it('cannot be switched on until the operator opens it', () => {
    const onSave = openForm({ ...base, allowed: false });
    expect(screen.getByText(/not open for your business yet/)).toBeTruthy();
    on();
    expect(screen.queryByRole('button', { name: 'Save evening report' })).toBeNull();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('needs a number to switch on, and says so under the field', () => {
    const onSave = openForm(base);
    on();
    save();
    expect(screen.getByText('Enter at least one WhatsApp number to switch it on.')).toBeTruthy();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('asks for the password to change the numbers, and sends it with the time, the numbers and every shop as no list', async () => {
    const onSave = openForm(base);
    on();
    fireEvent.change(screen.getByLabelText(/^WhatsApp number/), { target: { value: ' +256700000041 ' } });
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '20:00' } });
    save();
    expect(screen.getByText('Enter your password to change the numbers.')).toBeTruthy();
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/^Your password/), { target: { value: 'Fabricated-Pass-1' } });
    // The button holds itself for a moment after a press (BusyButton), as a person's second press comes later.
    await new Promise((done) => setTimeout(done, 20));
    save();
    expect(onSave).toHaveBeenCalledWith({
      enabled: true, send_at: '20:00', phones: ['+256700000041'], branch_ids: undefined, ai_lines: false, password: 'Fabricated-Pass-1',
    });
  });

  it('asks for no proof when the numbers stay the same', () => {
    const onSave = openForm({ ...base, enabled: true, phones: ['+256700000041'] });
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '20:00' } });
    expect(screen.queryByLabelText(/^Your password/)).toBeNull();
    save();
    expect(onSave).toHaveBeenCalledWith(expect.not.objectContaining({ password: expect.anything() }));
  });

  it('keeps What to look at off by default and switches it on with no AI assistant', () => {
    const onSave = openForm({ ...base, enabled: true, phones: ['+256700000041'] });
    expect(screen.queryByText(/AI/)).toBeNull();
    const group = screen.getByRole('radiogroup', { name: 'Add What to look at' });
    expect(within(group).getByRole('radio', { name: 'Off' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(within(group).getByRole('radio', { name: 'On' }));
    save();
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ ai_lines: true }));
  });

  it('sends the shops left ticked when one is taken out', () => {
    const onSave = openForm({ ...base, enabled: true, phones: ['+256700000041'] });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Market Shop' }));
    save();
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ branch_ids: ['b1'] }));
  });
});

// @vitest-environment jsdom
import { says } from '../../../components/amounts-test-kit';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import type { Collector } from '../../../api/credit-collector';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';

// Collect credit (issue #1151, ADR-179, FR-RET-126): the buyers who owe, first to chase first; a row opens the buyer's yes, the
// reminder our code wrote (the owner may change it) sent from the owner's own WhatsApp, and a promise to pay. Only for the owner
// (retail.credit.manage). Every name, number and amount is fabricated.

vi.setConfig({ testTimeout: 20000 });
// The action reads the shop's day itself (review of #1534), so the clock stands on the day after this fabricated list was read.
vi.useFakeTimers({ toFake: ['Date'] });
vi.setSystemTime(new Date('2026-12-18T09:00:00Z'));
afterAll(() => vi.useRealTimers());

const api = { list: vi.fn(), draft: vi.fn(), consent: vi.fn(), remind: vi.fn(), promise: vi.fn(), cancelPromise: vi.fn() };

vi.mock('../../../api/credit-collector', async (original) => {
  const real = await original<typeof import('../../../api/credit-collector')>();
  return {
    ...real,
    creditCollector: {
      list: (...a: unknown[]) => api.list(...a),
      draft: (...a: unknown[]) => api.draft(...a),
      consent: (...a: unknown[]) => api.consent(...a),
      remind: (...a: unknown[]) => api.remind(...a),
      promise: (...a: unknown[]) => api.promise(...a),
      cancelPromise: (...a: unknown[]) => api.cancelPromise(...a),
    },
  };
});

const { CreditCollectorPage } = await import('./credit-collector');

afterEach(() => {
  cleanup();
  Object.values(api).forEach((f) => f.mockReset());
  vi.restoreAllMocks();
});

const admin = mockMe('admin');
const seller = mockMe('sales');

const AGREED = '00000000-0000-4000-8000-00000000c201';
const NEW = '00000000-0000-4000-8000-00000000c202';

const LIST: Collector = {
  as_of: '2026-12-17', currency: 'UGX', remind_gap_days: 3, buyer_count: 2, promises_due_today: 1, promises_broken: 0,
  buyers: [
    {
      customer_id: AGREED, name: 'Test Buyer Old', contact: '0700000052', owed_minor: 200_000, days_owing: 60, oldest_overdue_days: 30,
      consent: 'agreed', remind: 'ok', promise: { id: 'p1', promised_on: '2026-12-17', amount_minor: 50_000, paid_minor: 0, state: 'due_today' },
    },
    { customer_id: NEW, name: 'Test Buyer New', contact: '0700000051', owed_minor: 200_000, days_owing: 2, consent: 'not_asked', remind: 'not_agreed' },
  ],
};

function renderAs(me: Me, ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? '' } as never}>{ui}</StaffContext.Provider>
    </QueryClientProvider>,
  );
}

describe('Collect credit (FR-RET-126)', () => {
  it('lists who owes most for longest first, with the promises of today above', async () => {
    api.list.mockResolvedValue(LIST);
    renderAs(admin, <CreditCollectorPage />);
    expect(await screen.findByText('1 promise is due today.')).toBeTruthy();
    const names = screen.getAllByRole('button', { expanded: false }).map((b) => b.textContent);
    expect(names[0]).toContain('Test Buyer Old');
    expect(names[1]).toContain('Test Buyer New');
    expect(screen.getByText(says('Owes UGX 200,000 for 60 days, 30 days late. Promised UGX 50,000 today.'))).toBeTruthy();
  });

  it('starts with the sum Credit control gives for every shop, with typed names told apart (issue #1401)', async () => {
    api.list.mockResolvedValue({ ...LIST, owed_minor: 400_000, owed_without_record_minor: 500_000, covers: { count: 2, of: 2, every: true }, closed_shops: [{ branch_id: 'b-9', name: 'Old Shop', owed_minor: 100_000 }] });
    renderAs(admin, <CreditCollectorPage />);
    const total = (await screen.findByText('Owed by customers')).closest('.key-figure');
    expect(total?.querySelector('.key-figure-value')?.textContent).toBe('UGX 900,000');
    expect(total?.textContent).toContain('All shops, as of 17 Dec 2026');
    expect(total?.textContent).toContain('Of it, at Old Shop (closed)UGX 100,000');
    expect(total?.textContent).toContain('With a recordUGX 400,000');
    expect(total?.textContent).toContain('No record, only in Credit salesUGX 500,000');
  });

  it('shows one sum when every buyer has a record', async () => {
    api.list.mockResolvedValue({ ...LIST, owed_minor: 400_000, owed_without_record_minor: 0 });
    renderAs(admin, <CreditCollectorPage />);
    const total = (await screen.findByText('Owed by customers')).closest('.key-figure');
    expect(total?.querySelector('.key-figure-value')?.textContent).toBe('UGX 400,000');
    expect(screen.queryByText('With a record')).toBeNull();
  });

  it('writes the reminder, lets the owner change the words above the fixed stop line, records it, then opens their WhatsApp', async () => {
    api.list.mockResolvedValue(LIST);
    api.draft.mockResolvedValue({ customer_id: AGREED, text: 'Hello Test Buyer Old. Reply STOP if you would rather not get these reminders.', owed_minor: 200_000, currency: 'UGX', contact: '0700000052' });
    api.remind.mockResolvedValue({ id: 'r1', customer_id: AGREED, channel: 'whatsapp', owed_minor: 200_000, currency: 'UGX', next_remind_on: '2026-12-20' });
    const tab = { location: { href: 'about:blank' }, opener: {} as unknown, close: vi.fn() };
    const open = vi.spyOn(window, 'open').mockReturnValue(tab as never);
    renderAs(admin, <CreditCollectorPage />);
    fireEvent.click(await screen.findByRole('button', { name: /Test Buyer Old/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Write the reminder' }));
    const box = (await screen.findByLabelText('Reminder')) as HTMLTextAreaElement;
    expect(api.draft).toHaveBeenCalledWith(AGREED);
    // The stop line is not in the box: it is a fixed line under it.
    expect(box.value).toBe('Hello Test Buyer Old.');
    expect(screen.getByText('Reply STOP if you would rather not get these reminders.')).toBeTruthy();
    fireEvent.change(box, { target: { value: 'Hello Test Buyer Old, see you Friday.' } });
    fireEvent.click(screen.getByRole('button', { name: /Send on WhatsApp/ }));
    expect(open).toHaveBeenCalledWith('about:blank', '_blank');
    await waitFor(() => expect(api.remind).toHaveBeenCalledWith(AGREED, 'whatsapp'));
    await waitFor(() => expect(tab.location.href).toBe(
      'https://wa.me/256700000052?text=Hello%20Test%20Buyer%20Old%2C%20see%20you%20Friday.%20Reply%20STOP%20if%20you%20would%20rather%20not%20get%20these%20reminders.',
    ));
    expect(tab.opener).toBeNull();
  });

  it('opens nothing when the server refuses the reminder', async () => {
    api.list.mockResolvedValue(LIST);
    api.draft.mockResolvedValue({ customer_id: AGREED, text: 'Hello Test Buyer Old. Reply STOP if you would rather not get these reminders.', owed_minor: 200_000, currency: 'UGX', contact: '0700000052' });
    api.remind.mockRejectedValue(new Error('This buyer was reminded less than 3 days ago.'));
    const tab = { location: { href: 'about:blank' }, opener: {} as unknown, close: vi.fn() };
    vi.spyOn(window, 'open').mockReturnValue(tab as never);
    renderAs(admin, <CreditCollectorPage />);
    fireEvent.click(await screen.findByRole('button', { name: /Test Buyer Old/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Write the reminder' }));
    await screen.findByLabelText('Reminder');
    fireEvent.click(screen.getByRole('button', { name: /Send as a text/ }));
    await waitFor(() => expect(api.remind).toHaveBeenCalledWith(AGREED, 'sms'));
    expect(await screen.findByText('This buyer was reminded less than 3 days ago.')).toBeTruthy();
    expect(window.location.href).not.toContain('sms:');
    await new Promise((r) => setTimeout(r, 30));
    fireEvent.click(screen.getByRole('button', { name: /Send on WhatsApp/ }));
    await waitFor(() => expect(tab.close).toHaveBeenCalled());
    expect(tab.location.href).toBe('about:blank');
  });

  it('refuses an empty reminder', async () => {
    api.list.mockResolvedValue(LIST);
    api.draft.mockResolvedValue({ customer_id: AGREED, text: 'Hello Test Buyer Old. Reply STOP if you would rather not get these reminders.', owed_minor: 200_000, currency: 'UGX', contact: '0700000052' });
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    renderAs(admin, <CreditCollectorPage />);
    fireEvent.click(await screen.findByRole('button', { name: /Test Buyer Old/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Write the reminder' }));
    fireEvent.change(await screen.findByLabelText('Reminder'), { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: /Send on WhatsApp/ }));
    expect(screen.getByRole('alert').textContent).toBe('Write the reminder first. It cannot be empty.');
    expect(open).not.toHaveBeenCalled();
    expect(api.remind).not.toHaveBeenCalled();
  });

  it('records a yes with how it was given before any reminder, and says why none can go yet', async () => {
    api.list.mockResolvedValue(LIST);
    api.consent.mockResolvedValue({ customer_id: NEW, consent: 'agreed', how: 'on_the_phone' });
    renderAs(admin, <CreditCollectorPage />);
    fireEvent.click(await screen.findByRole('button', { name: /Test Buyer New/ }));
    expect(screen.getByText('Ask them first if they agree to get reminders, then record their yes.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Write the reminder' })).toBeNull();
    expect(screen.getByRole('button', { name: 'They said stop' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'They said yes' }));
    expect(screen.getByRole('alert').textContent).toBe('Choose how they said yes first.');
    expect(api.consent).not.toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 30));
    fireEvent.click(screen.getByRole('radio', { name: 'On the phone' }));
    fireEvent.click(screen.getByRole('button', { name: 'They said yes' }));
    await waitFor(() => expect(api.consent).toHaveBeenCalledWith(NEW, 'agreed', 'on_the_phone'));
  });

  it('saves a promise only for a day ahead and up to what is owed', async () => {
    api.list.mockResolvedValue(LIST);
    api.promise.mockResolvedValue({ id: 'p2', promised_on: '2026-12-19', amount_minor: 30_000, paid_minor: 0, state: 'waiting' });
    renderAs(admin, <CreditCollectorPage />);
    fireEvent.click(await screen.findByRole('button', { name: /Test Buyer New/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save promise' }));
    expect(screen.getByRole('alert').textContent).toBe('Choose the day they will pay.');
    expect(api.promise).not.toHaveBeenCalled();
    // The busy button holds itself for a moment after a press, so a double tap sends once.
    await new Promise((r) => setTimeout(r, 30));
    fireEvent.change(screen.getByLabelText(/The day they will pay/), { target: { value: '2026-12-19' } });
    fireEvent.change(screen.getByLabelText(/How much they will pay/), { target: { value: '30000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save promise' }));
    await waitFor(() => expect(api.promise).toHaveBeenCalledWith(NEW, '2026-12-19', 30_000));
  });

  it('is the owner\'s only', () => {
    renderAs(seller, <CreditCollectorPage />);
    expect(screen.queryByRole('list')).toBeNull();
    expect(api.list).not.toHaveBeenCalled();
  });
});

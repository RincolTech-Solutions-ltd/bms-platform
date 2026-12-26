// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { businessToday, daysBefore, retail } from '../api/retail';
import { createMockRetail, mockMe } from '../api/retail-mock';
import { showDate } from '../app/ui/PeriodPicker';
import { StaffContext } from '../areas/staff/context';
import { BankingForm } from '../areas/staff/retail/banking';
import { offlineEntry } from './entries';
import { OfflineProvider } from './offline-context';
import type { OutboxItem } from './outbox';
import { testOffline } from './test-kit';

// Issue #1575: a banking kept on the phone is not in the server's cash book yet, so Add banking, opened again, filled in the same cash under a
// new key, and saving it recorded that cash twice. Fabricated shops and amounts.

vi.setConfig({ testTimeout: 20000 });

const admin = mockMe('admin');
const [branch = '', other = ''] = (admin.branches ?? []).map((b) => b.id ?? '');
const today = businessToday();

/** The shop's cash to bank as the server has it. */
let banked = 0;
let reads: (() => void)[] | null = null;
const createBanking = vi.fn();

beforeEach(() => {
  banked = 0;
  reads = null;
  sessionStorage.clear();
  createBanking.mockReset().mockImplementation(async (body: { amount_minor?: number }) => ({ id: 'b9', business_date: today, amount_minor: body.amount_minor }));
  Object.assign(retail, createMockRetail(), {
    createBanking,
    bankingExpected: async () => {
      const answer = { business_date: today, cash_expected_minor: 700, banked_so_far_minor: banked };
      await new Promise<void>((done) => { if (reads) reads.push(done); else done(); });
      return answer;
    },
    cashDaily: async () => ({ items: [{ branch_id: branch, business_date: daysBefore(today, 1), unbanked_running_minor: 500 }, { branch_id: branch, business_date: today, unbanked_running_minor: 500 }] }),
  });
});
afterEach(cleanup);

type Phone = NonNullable<ReturnType<typeof testOffline>>;
const phoneWith = (options: Parameters<typeof testOffline>[1] = {}): Phone => {
  const phone = testOffline(admin, options);
  if (!phone) throw new Error('the mock admin works offline');
  return phone;
};
const keep = (phone: Phone, over: { branchId?: string; key?: string } = {}): Promise<unknown> => phone.engine.queue(offlineEntry({
  kind: 'banking', body: { branch_id: over.branchId ?? branch, amount_minor: 700 }, key: over.key ?? 'k-first', branchId: over.branchId ?? branch, branchName: 'Test Shop', amountMinor: 700, scope: phone.scope, now: new Date(),
}));

function open(phone: Phone, earlier?: string) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me: admin, branch }}>
        <OfflineProvider value={phone}><BankingForm branchId={branch} earlier={earlier} /></OfflineProvider>
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
}
const amount = () => (screen.getByLabelText('Amount banked') as HTMLInputElement).value;
const save = () => fireEvent.click(screen.getByRole('button', { name: /^Save banking/ }));
const item = (phone: Phone, key: string): OutboxItem | undefined => phone.engine.snapshot().items.find((i) => i.id === key);

describe('Add banking while a banking of this shop waits on the phone', () => {
  it.each([['today', undefined], ['earlier days', daysBefore(today, 1)]])('fills in no amount for the cash of %s, and says which one waits, with its amount and day', async (_of, earlier) => {
    const phone = phoneWith();
    await keep(phone);
    open(phone, earlier);
    await screen.findByText('Cash expected');
    if (earlier) await screen.findByLabelText('Cash of earlier days');
    expect(amount()).toBe('');
    const said = screen.getByTestId('banking-waits').textContent ?? '';
    expect(said).toContain(`A banking of UGX 700 for ${showDate(today)} is on this phone and not sent yet.`);
    expect(said).toContain('no amount is filled in');
    // Nothing typed, nothing saved.
    save();
    expect(createBanking).not.toHaveBeenCalled();
  });

  it('still saves another banking that is typed, under a key of its own', async () => {
    const phone = phoneWith();
    await keep(phone);
    open(phone);
    await screen.findByText('Cash expected');
    fireEvent.change(screen.getByLabelText('Amount banked'), { target: { value: '200' } });
    save();
    await waitFor(() => expect(createBanking).toHaveBeenCalledTimes(1));
    expect(createBanking.mock.calls[0]?.[0]).toMatchObject({ amount_minor: 200 });
    expect(createBanking.mock.calls[0]?.[1]).not.toBe('k-first');
    expect(item(phone, 'k-first')?.state).toBe('queued');
  });

  it('fills the amount in as before for a banking of another shop', async () => {
    const phone = phoneWith();
    await keep(phone, { branchId: other });
    open(phone);
    await waitFor(() => expect(amount()).toBe('700'));
    expect(screen.queryByTestId('banking-waits')).toBeNull();
  });

  it('once it is sent, fills in only what is left, and nothing until the figures know of it', async () => {
    const phone = phoneWith({ deps: { send: async () => { banked = 600; return { status: 201, body: { id: 'b1' } }; } } });
    await keep(phone);
    open(phone);
    await screen.findByText('Cash expected');
    reads = [];
    await act(() => phone.engine.sync());
    await waitFor(() => expect(item(phone, 'k-first')?.state).toBe('sent'));
    expect(amount()).toBe('');
    expect(screen.getByTestId('banking-waits').textContent).toContain('is sent. The figures are being loaded again.');
    const waiting = reads;
    reads = null;
    await act(async () => waiting.forEach((done) => done()));
    await waitFor(() => expect(amount()).toBe('100'));
    expect(screen.queryByTestId('banking-waits')).toBeNull();
  });

  it('says one that did not go through too, with the way to it', async () => {
    const phone = phoneWith({ deps: { send: async () => ({ status: 422, body: { code: 'validation_failed', detail: 'Refused.' } }) } });
    await keep(phone);
    await phone.engine.sync();
    expect(item(phone, 'k-first')?.state).toBe('failed');
    open(phone);
    await screen.findByText('Cash expected');
    expect(amount()).toBe('');
    expect(screen.getByTestId('banking-waits').textContent).toContain('is on this phone and did not go through.');
    expect(screen.getByRole('button', { name: 'See what to do' })).toBeTruthy();
  });

  it('kept from this form while offline and opened again, is not filled in a second time', async () => {
    const phone = phoneWith({ online: false });
    const client = new QueryClient();
    client.setQueryData(['retail', 'banking-expected', branch, today], { business_date: today, cash_expected_minor: 700, banked_so_far_minor: 0 });
    render(
      <QueryClientProvider client={client}>
        <StaffContext.Provider value={{ me: admin, branch }}><OfflineProvider value={phone}><BankingForm branchId={branch} /></OfflineProvider></StaffContext.Provider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(amount()).toBe('700'));
    save();
    fireEvent.click(await screen.findByRole('button', { name: 'Record another' }));
    expect(amount()).toBe('');
    expect(screen.getByTestId('banking-waits')).toBeTruthy();
  });

  // A shared phone: one person keeps a banking and signs out, and another signs in.
  const byAnother = (over: { branchId?: string; scope?: string } = {}) => offlineEntry({
    kind: 'banking', body: { branch_id: over.branchId ?? branch, amount_minor: 640 }, key: 'k-other', branchId: over.branchId ?? branch, branchName: 'Test Shop', amountMinor: 640, detail: 'Test note', scope: over.scope ?? 'test.example|someone-else', now: new Date(),
  });

  it('kept by someone else, fills in no amount and says only that it waits', async () => {
    const phone = phoneWith();
    await phone.store.putItem(byAnother());
    open(phone);
    const said = await screen.findByTestId('banking-waits');
    await screen.findByText('Cash expected');
    expect(amount()).toBe('');
    expect(said.textContent).toContain("Someone else's banking of this shop waits on this phone until they sign in here.");
    expect(said.textContent).not.toMatch(/640|Test note|someone-else/);
    save();
    expect(createBanking).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Amount banked'), { target: { value: '200' } });
    save();
    await waitFor(() => expect(createBanking).toHaveBeenCalledTimes(1));
  });

  it.each([['of another shop', { branchId: other }], ['of another business', { scope: 'other.example|someone-else' }]])('kept by someone else %s, changes nothing', async (_of, over) => {
    const phone = phoneWith();
    await phone.store.putItem(byAnother(over));
    open(phone);
    await waitFor(() => expect(amount()).toBe('700'));
    expect(screen.queryByTestId('banking-waits')).toBeNull();
  });
});

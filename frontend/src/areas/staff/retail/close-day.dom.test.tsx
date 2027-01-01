// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { businessToday, daysBefore, lastDays, retail, type CashDailyRow } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { ALL_BRANCHES } from '../../../auth/branch';
import { StaffContext } from '../context';
import { AddBankingScreen, BankingReportScreen } from './banking';
import { CashSummary } from './cash-summary';
import { CashWhyScreen } from './cash-why';
import { CloseDayScreen } from './close-day';

// Issue #1511 (ADR-236): one page says what is left to do to close the day, and the cash book opens on today with the one answer
// first. Fabricated shops and amounts only.

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, useRouter: () => ({ navigate: () => undefined, state: { location: { pathname: '/' } } }), Link: ({ children, to, search, 'aria-label': label }: { children: unknown; to: string; search?: Record<string, string>; 'aria-label'?: string }) => <a aria-label={label} href={search ? `${to}?${new URLSearchParams(search).toString()}` : to}>{children as never}</a> };
});

const admin = mockMe('admin');
const [a, b] = (admin.branches ?? []).flatMap((x) => (x.id ? [x.id] : []));
if (a === undefined || b === undefined) throw new Error('the mock admin needs two shops');
const today = businessToday();
const day = (over: Partial<CashDailyRow> = {}): CashDailyRow => ({
  branch_id: a, business_date: today, ledger_basis: true, historical: false, cash_takings_minor: 90_000, cash_sale_voids_minor: 0, expense_voids_minor: 0, advance_voids_minor: 0,
  repayment_voids_minor: 0, banking_voids_minor: 0, withdrawal_voids_minor: 0, expenses_minor: 8_000, advances_out_minor: 0, repayments_in_minor: 0, withdrawals_in_minor: 0, banked_minor: 0,
  cash_expected_minor: 82_000, cash_purchases_minor: 0, savings_minor: 0, savings_voids_minor: 0, opening_minor: 20_000, closing_minor: 102_000, other_movements_minor: 0,
  expected_to_bank_minor: 70_000, unbanked_running_minor: 70_000, daily_profit_minor: 30_000, banking_flag: 'not_banked', ...over,
});
const book = (items: CashDailyRow[]) => vi.spyOn(retail, 'cashDaily').mockResolvedValue({ currency: 'UGX', from: today, to: today, items });

const fresh = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
function show(page: 'close' | 'book' | 'why' | 'banking' | 'add', { me = admin as Me, branch = a as string, client = fresh() } = {}) {
  render(
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch }}>{page === 'close' ? <CloseDayScreen /> : page === 'book' ? <CashSummary /> : page === 'banking' ? <BankingReportScreen /> : page === 'add' ? <AddBankingScreen /> : <CashWhyScreen />}</StaffContext.Provider>
    </QueryClientProvider>,
  );
}
const figure = () => document.querySelector('.key-figure-value')?.textContent;
const note = () => document.querySelector('.key-figure-note')?.textContent;
/** Both forms' answers once everything of today is recorded. */
function recorded() {
  vi.spyOn(retail, 'savingsSuggestion').mockResolvedValue({ suggestion_token: 't', total_sold_minor: 90_000, existing_id: 's', existing_amount_minor: 12_000 });
  vi.spyOn(retail, 'bankingExpected').mockResolvedValue({ expected_minor: 58_000, banked_so_far_minor: 58_000 });
}
const without = (...gone: string[]) => ({ ...admin, permissions: (admin.permissions ?? []).filter((p) => !gone.includes(p)) }) as Me;

beforeEach(() => {
  book([day()]);
  vi.spyOn(retail, 'savingsSuggestion').mockResolvedValue({ suggestion_token: 't', total_sold_minor: 90_000, suggested_minor: 12_000 });
  vi.spyOn(retail, 'bankingExpected').mockResolvedValue({ expected_minor: 70_000, banked_so_far_minor: 0 });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

describe('Close the day', () => {
  it('says how many things are left, each one tap from its form, and the next one in the bar', async () => {
    show('close');
    expect(await screen.findByText('2 things')).toBeTruthy();
    const left = within(screen.getByRole('list', { name: 'To do' })).getAllByRole('link');
    expect(left.map((l) => l.getAttribute('href'))).toEqual(['/staff/retail/savings/new', '/staff/retail/banking/new']);
    expect(left[0]?.textContent).toContain('UGX 12,000');
    expect(left[1]?.textContent).toContain('UGX 70,000');
    expect(document.querySelector('.action-bar')?.textContent).toBe('Add savings');
    // The cash to count is the cash book's own closing.
    expect(screen.getByRole('link', { name: /^Count the cash/ }).textContent).toContain('UGX 102,000');
  });

  it('says nothing is left once both are recorded, with no button in the bar', async () => {
    vi.spyOn(retail, 'savingsSuggestion').mockResolvedValue({ suggestion_token: 't', total_sold_minor: 90_000, existing_id: 's', existing_amount_minor: 12_000 });
    vi.spyOn(retail, 'bankingExpected').mockResolvedValue({ expected_minor: 58_000, banked_so_far_minor: 58_000 });
    show('close');
    expect(await screen.findByText('Nothing')).toBeTruthy();
    expect(within(screen.getByRole('list', { name: 'Done' })).getAllByRole('listitem').map((l) => l.textContent)).toEqual([expect.stringContaining('Savings set aside'), expect.stringContaining('Cash banked')]);
    expect(document.querySelector('.action-bar')).toBeNull();
  });

  it('never says nothing is left while a read failed', async () => {
    vi.spyOn(retail, 'savingsSuggestion').mockResolvedValue({ suggestion_token: 't', total_sold_minor: 0, suggested_minor: 0 });
    vi.spyOn(retail, 'bankingExpected').mockRejectedValue(new Error('down'));
    show('close');
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByText('Nothing')).toBeNull();
    // It says that it does not know, not only an error (ADR-236 decision 5).
    expect(figure()).toBe('Not sure');
    expect(note()).toBe('Not everything could be checked. There may be more.');
  });

  it('says it is checking, never Nothing, over an old copy whose reads have not answered yet', async () => {
    const client = fresh();
    const old = { updatedAt: Date.now() - 8 * 3_600_000 };
    client.setQueryData(['retail', 'savings-suggestion', a, today], { suggestion_token: 't', total_sold_minor: 0, suggested_minor: 0 }, old);
    client.setQueryData(['retail', 'banking-expected', a, today], { expected_minor: 0, banked_so_far_minor: 0 }, old);
    client.setQueryData(['retail', 'cash-daily', [a], lastDays(7, today).from, today], { items: [day({ expected_to_bank_minor: 0, unbanked_running_minor: 0 })] }, old);
    let answer: (v: never) => void = () => undefined;
    vi.spyOn(retail, 'bankingExpected').mockReturnValue(new Promise((done) => { answer = done; }));
    vi.spyOn(retail, 'savingsSuggestion').mockResolvedValue({ suggestion_token: 't', total_sold_minor: 0, suggested_minor: 0 });
    show('close', { client });
    await waitFor(() => expect(client.isFetching()).toBe(1));
    expect(figure()).toBe('Checking');
    expect(note()).toBe('Checking the latest. There may be more.');
    expect(document.body.textContent).not.toMatch(/Nothing|is done|No cash to bank/);
    answer({ expected_minor: 70_000, banked_so_far_minor: 0 } as never);
    expect(await screen.findByText('1 thing')).toBeTruthy();
  });

  it('after midnight names the day whose cash is not banked, opens the banking for it, and does not say all is done', async () => {
    vi.spyOn(retail, 'savingsSuggestion').mockResolvedValue({ suggestion_token: 't', total_sold_minor: 0, suggested_minor: 0 });
    vi.spyOn(retail, 'bankingExpected').mockResolvedValue({ expected_minor: 0, banked_so_far_minor: 0 });
    const last = daysBefore(today, 1);
    book([day({ business_date: last })]);
    show('close');
    expect(await screen.findByText('1 thing')).toBeTruthy();
    const row = within(screen.getByRole('list', { name: 'To do' })).getByRole('link');
    expect(row.textContent).toMatch(/^Cash up to \d+ \w+ is not all banked.*UGX 70,000/);
    expect(row.getAttribute('href')).toBe(`/staff/retail/banking/new?earlier=${last}`);
    expect(document.querySelector('.action-bar')?.textContent).toBe('Add banking');
    expect(document.querySelector('.action-bar a')?.getAttribute('href')).toBe(`/staff/retail/banking/new?earlier=${last}`);
    expect(document.body.textContent).not.toContain('is done');
    // A person who may only look opens the day, and is offered no banking.
    cleanup();
    show('close', { me: without('retail.banking.record') });
    expect(await screen.findByText('1 thing')).toBeTruthy();
    expect(within(screen.getByRole('list', { name: 'To do' })).getByRole('link').getAttribute('href')).toBe(`/staff/retail/cash-summary?day=${last}`);
    expect(document.querySelector('.action-bar')).toBeNull();
  });

  describe('Add banking opened for the cash of earlier days', () => {
    const last = daysBefore(today, 1);
    const amount = () => (screen.getByLabelText('Amount banked') as HTMLInputElement).value.replace(/\D/g, '');
    const open = (search = `?earlier=${last}`) => {
      sessionStorage.clear();
      window.history.replaceState(null, '', `/staff/retail/banking/new${search}`);
      show('add');
    };

    it('starts from that cash and names its day, not from the 0 of the new day', async () => {
      vi.spyOn(retail, 'bankingExpected').mockResolvedValue({ expected_minor: 0, banked_so_far_minor: 0 });
      book([day({ business_date: last })]);
      open();
      await waitFor(() => expect(amount()).toBe('70000'));
      expect(screen.getByLabelText('Cash of earlier days').textContent).toMatch(/^Not banked, up to \d+ \w+UGX 70,000$/);
    });

    it('takes the amount from the cash book, so what was banked since is not offered again', async () => {
      vi.spyOn(retail, 'bankingExpected').mockResolvedValue({ expected_minor: 0, banked_so_far_minor: 70_000 });
      book([day({ business_date: last }), day({ unbanked_running_minor: 0, banked_minor: 70_000 })]);
      open();
      await waitFor(() => expect(amount()).toBe('0'));
      expect(screen.queryByLabelText('Cash of earlier days')).toBeNull();
    });

    it('fills in no amount when the cash book could not be read, and starts from today without the link', async () => {
      vi.spyOn(retail, 'cashDaily').mockRejectedValue(new Error('down'));
      open();
      expect(await screen.findByRole('alert')).toBeTruthy();
      expect(amount()).toBe('');
      cleanup();
      open('');
      await waitFor(() => expect(amount()).toBe('70000'));
      expect(screen.queryByRole('alert')).toBeNull();
    });
  });

  it('offers yesterday, and says earlier days were not checked, to a person not sent the profit figures', async () => {
    recorded();
    const { unbanked_running_minor, closing_minor, ...sent } = day();
    void [unbanked_running_minor, closing_minor];
    book([sent]);
    show('close', { me: without('retail.profit.read') });
    expect(await screen.findByText('Nothing')).toBeTruthy();
    expect(note()).toContain('Not checked here: cash left from earlier days.');
    expect(screen.getByRole('link', { name: /^Closing late\? See yesterday/ }).getAttribute('href')).toBe(`/staff/retail/cash-summary?day=${daysBefore(today, 1)}`);
  });

  it('never calls the day done for a person who may not see the savings and the banking', async () => {
    show('close', { me: without('retail.savings.record', 'retail.banking.record') });
    expect(await screen.findByText('Nothing for you')).toBeTruthy();
    expect(note()).toBe('You have nothing left to do for today. Not checked here: the savings and the banking. Ask the person who sees them.');
    expect(document.body.textContent).not.toContain('is done');
  });

  it('says that nothing else must be done when only savings the shop does not usually make are open', async () => {
    recorded();
    vi.spyOn(retail, 'savingsSuggestion').mockResolvedValue({ suggestion_token: 't', total_sold_minor: 90_000, suggested_minor: 12_000 });
    book([day(), ...[1, 2, 3].map((n) => day({ business_date: daysBefore(today, n), unbanked_running_minor: 0 }))].map((d) => ({ ...d, ...(d.business_date === today ? { unbanked_running_minor: 0, banked_minor: 70_000 } : {}) })));
    show('close');
    expect(await screen.findByText('Nothing')).toBeTruthy();
    expect(note()).toContain('Everything that must be done for today is done.');
    expect(screen.getByRole('list', { name: 'If you want' })).toBeTruthy();
  });

  it('asks which shop first, and is refused to a person without the cash book', async () => {
    show('close', { branch: ALL_BRANCHES });
    expect(screen.getByText('Choose a branch to continue:')).toBeTruthy();
    cleanup();
    show('close', { me: mockMe('sales') });
    expect(screen.queryByText('Left to do today')).toBeNull();
    expect(screen.queryByText('Choose a branch to continue:')).toBeNull();
  });
});

describe('the Banking report', () => {
  const banked = (branch_id: string | undefined, unbanked_running_minor: number) => ({ branch_id, business_date: today, cash_expected_minor: 90_000, expected_minor: 90_000, banked_minor: 0, unbanked_running_minor, entries: [] });
  const report = (items: ReturnType<typeof banked>[]) => vi.spyOn(retail, 'bankingReport').mockResolvedValue({ currency: 'UGX', from: today, to: today, items });

  it('adds what waits in each shop, takes nothing off for a shop that banked too much, and names the shops', async () => {
    report([banked(a, 100_000), banked(b, -50_000)]);
    show('banking', { branch: ALL_BRANCHES });
    await waitFor(() => expect(figure()).toBe('UGX 100,000'));
    const names = (admin.branches ?? []).map((x) => x.name ?? '');
    const covers = document.querySelector('.key-figure .covers')?.textContent ?? '';
    for (const name of names.slice(0, 2)) expect(covers).toContain(name);
    expect(covers).toContain('as of today');
  });

  it('names a shop with no record in the days as not counted', async () => {
    report([banked(a, 100_000)]);
    show('banking', { branch: ALL_BRANCHES });
    await waitFor(() => expect(figure()).toBe('UGX 100,000'));
    expect(note()).toMatch(/^Not counted, no records in these days: /);
    expect(note()).toContain(admin.branches?.[1]?.name);
  });

  it('does not name an office that never sells as not counted', async () => {
    report([banked(a, 100_000)]);
    const me = { ...admin, branches: (admin.branches ?? []).map((x) => (x.id === b ? { ...x, sells_goods: false } : x)) } as Me;
    show('banking', { me, branch: ALL_BRANCHES });
    await waitFor(() => expect(figure()).toBe('UGX 100,000'));
    expect(note() ?? '').not.toContain(admin.branches?.[1]?.name);
  });

  it('reads the day and the shop a line of a Cash book day names, not the 30 days of the shop chosen at the top (issue #1870)', async () => {
    const read = report([banked(b, 40_000)]);
    window.history.replaceState(null, '', `/staff/retail/banking-report?day=2026-03-04&branch=${b}`);
    show('banking', { me: without('retail.banking.record'), branch: a });
    await waitFor(() => expect(figure()).toBe('UGX 40,000'));
    expect(read).toHaveBeenLastCalledWith({ branchIds: [b], from: '2026-03-04', to: '2026-03-04' });
    expect(document.querySelector('.key-figure')?.textContent).toContain('Unbanked by then');
  });
});

describe('the cash book opens on today', () => {
  it('says the cash that should be in the shop first, then where it came from, the lines with nothing folded', async () => {
    show('book');
    expect(await screen.findByText('Cash that should be in the shop')).toBeTruthy();
    expect(figure()).toBe('UGX 102,000');
    const side = (name: string) => within(screen.getByRole('list', { name })).getAllByRole('listitem').map((l) => l.textContent?.replace(/\s+/g, ' ').trim());
    expect(side('Money in')).toEqual(['Cash sales and payments UGX 90,000']);
    expect(side('Money out')).toEqual(['Expenses UGX 8,000']);
    const none = screen.getByRole('button', { name: /^Nothing today for 8 others/ });
    expect(none.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByRole('link', { name: /^Why this amount\?/ }).getAttribute('href')).toBe(`/staff/retail/cash-summary/why?branch=${a}&day=${today}`);
    expect(document.querySelector('.action-bar')?.textContent).toBe('Close the day');
  });

  it('says in words that an amount below zero was entered wrongly, with the way to why', async () => {
    book([day({ closing_minor: -4_000 })]);
    show('book');
    const note = await screen.findByRole('note');
    expect(note.textContent).toContain('The cash cannot be below zero, so something was entered wrongly.');
    expect(within(note).getByRole('link', { name: /^Why this amount\?/ })).toBeTruthy();
  });

  it('adds the shops up for all shops, each shop one tap from its own day', async () => {
    book([day(), day({ branch_id: b, closing_minor: 8_000 })]);
    show('book', { branch: ALL_BRANCHES });
    expect(await screen.findByText('Cash that should be in the shops')).toBeTruthy();
    expect(figure()).toBe('UGX 110,000');
    screen.getByRole('button', { name: /^Test Branch B/ }).click();
    expect(await screen.findByText('Cash that should be in the shop')).toBeTruthy();
    expect(figure()).toBe('UGX 8,000');
  });

  it.each([['a phone', true], ['a laptop', false]])('says the money in, out, other changes and expected of the shops together for one day, on %s', async (_, phone) => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: phone && query.includes('max-width'), media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
    book([day({ other_movements_minor: 300 }), day({ branch_id: b, closing_minor: 8_000 })]);
    show('book', { branch: ALL_BRANCHES });
    const all = await screen.findByRole('button', { name: /^All/ });
    const said = all.textContent?.replace(/\s+/g, ' ');
    for (const part of ['In UGX 180,000', 'Out UGX 16,000', 'Other changes UGX 300', 'Expected UGX 164,000', 'In the shop UGX 110,300']) expect(said).toContain(part);
    // A shop's own row stays short on a phone; it opens on its day.
    expect(/ In UGX/.test(screen.getByRole('button', { name: /^Test Branch B/ }).textContent ?? '')).toBe(!phone);
    vi.unstubAllGlobals();
  });

  it('says early in the day what the last day left, and that nothing is recorded yet', async () => {
    vi.spyOn(retail, 'cashDaily').mockImplementation(async (q) => ({ currency: 'UGX', from: q.from, to: q.to, items: q.from === today ? [] : [day({ business_date: '2026-01-02', closing_minor: 33_000 })] }));
    show('book');
    expect(await screen.findByText('UGX 33,000')).toBeTruthy();
    expect(screen.getByText('Nothing in the cash book yet today.')).toBeTruthy();
    expect(screen.getByText(/the end of 2 Jan/)).toBeTruthy();
  });

  it('works nothing out for a reader who is not sent the closing', async () => {
    const { opening_minor, closing_minor, other_movements_minor, cash_purchases_minor, savings_minor, savings_voids_minor, expected_to_bank_minor, unbanked_running_minor, daily_profit_minor, banking_flag, ...sent } = day();
    void [opening_minor, closing_minor, other_movements_minor, cash_purchases_minor, savings_minor, savings_voids_minor, expected_to_bank_minor, unbanked_running_minor, daily_profit_minor, banking_flag];
    book([sent]);
    show('book', { me: { ...admin, permissions: (admin.permissions ?? []).filter((p) => p !== 'retail.profit.read') } as Me });
    expect(await screen.findByText('Cash expected today')).toBeTruthy();
    expect(figure()).toBe('UGX 82,000');
    expect(document.body.textContent).not.toMatch(/Started the day with|should be in the shop|Why this amount/);
  });
});

describe('why this amount', () => {
  it('says how the amount was worked out on a day that adds up', async () => {
    window.history.replaceState(null, '', `/staff/retail/cash-summary/why?branch=${a}&day=${today}`);
    vi.spyOn(retail, 'cashGaps').mockResolvedValue({ signals: [], causes: [] } as never);
    show('why');
    expect(await screen.findByText(/The day started with/)).toBeTruthy();
    expect(document.body.textContent?.replace(/\s+/g, ' ')).toContain('The day started with UGX 20,000. UGX 90,000 came in and UGX 8,000 went out. That leaves UGX 102,000.');
    expect(screen.getByText('Nothing looks wrong on this day.')).toBeTruthy();
  });
});

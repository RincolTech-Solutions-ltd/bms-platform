// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { businessToday, retail, type CashDailyRow } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { ALL_BRANCHES } from '../../../auth/branch';
import { StaffContext } from '../context';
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

function show(page: 'close' | 'book' | 'why', { me = admin as Me, branch = a as string } = {}) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch }}>{page === 'close' ? <CloseDayScreen /> : page === 'book' ? <CashSummary /> : <CashWhyScreen />}</StaffContext.Provider>
    </QueryClientProvider>,
  );
}
const figure = () => document.querySelector('.key-figure-value')?.textContent;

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

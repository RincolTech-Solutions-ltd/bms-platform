// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SavingsSuggestion } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';

// The line under Suggested savings (issue #1001): the real figures of the shown day, for something to save, nothing because the
// expenses are at least the profit (with a link to that day's expenses and the hint that an amount can still be typed), and no
// sales yet. The suggestion rule is the server's and untouched. Fabricated amounts.

vi.setConfig({ testTimeout: 20000 });

const address = vi.hoisted(() => ({ search: {} as Record<string, string> }));
const listExpenses = vi.fn();
const savingsSuggestion = vi.fn();
const createSavings = vi.fn();
const listSavings = vi.fn();
const savingsGroups = vi.fn();

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, useNavigate: () => vi.fn(), useRouter: () => ({ state: { location: { search: address.search } } }), Link: ({ children, to, search }: { children: unknown; to: string; search?: { day?: string; branch?: string } }) => <a href={search?.day ? `${to}?day=${search.day}&branch=${search.branch}` : to}>{children as never}</a> };
});

vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return {
    ...real,
    retail: {
      ...real.retail,
      savingsSuggestion: (...a: unknown[]) => savingsSuggestion(...a),
      listExpenses: (...a: unknown[]) => listExpenses(...a),
      createSavings: (...a: unknown[]) => createSavings(...a),
      listSavings: (...a: unknown[]) => listSavings(...a),
      savingsGroups: (...a: unknown[]) => savingsGroups(...a),
    },
  };
});

const { businessToday, daysBefore } = await import('../../../api/retail');
const { AddSavingsScreen } = await import('./savings');
const { ExpenseRecords } = await import('./expenses');

afterEach(() => {
  cleanup();
  savingsSuggestion.mockReset();
  createSavings.mockReset();
  listSavings.mockReset();
  savingsGroups.mockReset();
  sessionStorage.clear();
  localStorage.clear();
});

const admin = mockMe('admin');
const branch = admin.branches?.[0]?.id ?? '';
const today = businessToday();
const base = { branch_id: branch, business_date: today, suggestion_token: 'tok-1', may_change_amount: true, savings_rate_bp: 5000 };

const amount = () => screen.getByLabelText(/Amount to save/) as HTMLInputElement;

function open(me = admin) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch }}>
        <AddSavingsScreen />
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
}

const why = () => screen.findByTestId('suggestion-why');
const answer = (extra: Partial<SavingsSuggestion>) => savingsSuggestion.mockResolvedValue({ ...base, ...extra });

describe('the explanation under Suggested savings (#1001)', () => {
  it('something to save: profit, minus expenses, the rate and the suggestion, in the real figures', async () => {
    answer({ total_sold_minor: 487500, daily_profit_minor: 146100, day_expenses_minor: 20000, available_minor: 126100, suggested_minor: 63050 });
    listSavings.mockResolvedValue([]);
    open();
    const line = await why();
    expect(line.textContent).toBe('Profit UGX 146,100, minus expenses UGX 20,000 = UGX 126,100. 50% of profit after expenses is UGX 63,050.');
    expect(screen.queryByRole('link', { name: /expenses/ })).toBeNull();
    // directly under Suggested savings, before the amount box
    const figure = screen.getByText('Suggested savings');
    expect(figure.closest('.key-figure')?.parentElement?.nextElementSibling).toBe(line);
    expect(line.textContent).not.toMatch(/[\u2013\u2014]/);
  });

  it('shows the rate the business uses, not a fixed half', async () => {
    answer({ savings_rate_bp: 2500, total_sold_minor: 100000, daily_profit_minor: 40000, day_expenses_minor: 0, available_minor: 40000, suggested_minor: 10000 });
    listSavings.mockResolvedValue([]);
    open();
    expect((await why()).textContent).toBe('Profit UGX 40,000, minus expenses UGX 0 = UGX 40,000. 25% of profit after expenses is UGX 10,000.');
  });

  it('zero because the expenses are more than the profit: says why, links to that day\'s expenses and says an amount can be typed', async () => {
    answer({ total_sold_minor: 487500, daily_profit_minor: 146100, day_expenses_minor: 435000, available_minor: 0, suggested_minor: 0 });
    listSavings.mockResolvedValue([]);
    open();
    const line = await why();
    expect(line.textContent).toContain('Nothing to suggest today. Profit UGX 146,100 is less than expenses UGX 435,000.');
    expect(line.textContent).toContain('You can still type an amount to save below.');
    const link = within(line).getByRole('link', { name: "See today's expenses" });
    expect(link.getAttribute('href')).toBe(`/staff/retail/expenses?day=${today}&branch=${branch}`);
    expect(screen.getByText('UGX 0', { selector: '.key-figure-value' })).toBeTruthy();
    expect(amount()).toBeTruthy();
  });

  it('something left but the suggestion is zero (rate 0 or rounding): says so, never blames the expenses', async () => {
    answer({ savings_rate_bp: 0, total_sold_minor: 90000, daily_profit_minor: 146101, day_expenses_minor: 146100, available_minor: 1, suggested_minor: 0 });
    listSavings.mockResolvedValue([]);
    open();
    const line = await why();
    expect(line.textContent).toBe('Profit UGX 146,101, minus expenses UGX 146,100 = UGX 1. 0% of profit after expenses is UGX 0.');
    expect(line.textContent).not.toMatch(/Nothing to suggest|not more than|less than/);
    expect(within(line).queryByRole('link')).toBeNull();
  });

  it('zero with profit equal to the expenses reads as not more, never as less', async () => {
    answer({ total_sold_minor: 90000, daily_profit_minor: 30000, day_expenses_minor: 30000, available_minor: 0, suggested_minor: 0 });
    listSavings.mockResolvedValue([]);
    open();
    expect((await why()).textContent).toContain('Profit UGX 30,000 is not more than expenses UGX 30,000.');
  });

  it('no sales yet: one plain line and no link', async () => {
    answer({ total_sold_minor: 0, daily_profit_minor: 0, day_expenses_minor: 0, available_minor: 0, suggested_minor: 0 });
    listSavings.mockResolvedValue([]);
    open();
    const line = await why();
    expect(line.textContent).toBe('No sales recorded today yet.');
    expect(within(line).queryByRole('link')).toBeNull();
  });

  it('a person who may not change the amount is not told to type one', async () => {
    answer({ may_change_amount: false, total_sold_minor: 487500, daily_profit_minor: 146100, day_expenses_minor: 435000, available_minor: 0, suggested_minor: 0 });
    listSavings.mockResolvedValue([]);
    open();
    const line = await why();
    expect(line.textContent).not.toContain('type an amount');
    expect(within(line).getByRole('link')).toBeTruthy();
  });

  it('says nothing without the figures (no profit access): the line is absent', async () => {
    answer({ suggested_minor: 4000, total_sold_minor: 50000, savings_rate_bp: undefined });
    listSavings.mockResolvedValue([]);
    open();
    await screen.findByText('UGX 4,000', { selector: '.key-figure-value' });
    expect(screen.queryByTestId('suggestion-why')).toBeNull();
  });
});

describe('the expenses list opened from the link (#1001)', () => {
  it('starts on the named day alone, and on the last 30 days without one', async () => {
    const { renderHook } = await import('@testing-library/react');
    const { useWindow } = await import('./cash-ui');
    const named = renderHook(() => useWindow(30, '2026-12-03')).result.current;
    expect([named.from, named.to]).toEqual(['2026-12-03', '2026-12-03']);
    const plain = renderHook(() => useWindow()).result.current;
    expect(plain.to).toBe(today);
    // Today and the 29 days before it (issue #1438).
    expect(plain.from).toBe(daysBefore(today, 29));
  });
});

describe('the expenses list opened from the link shows that shop only (#1001)', () => {
  it('reads the day and the shop from the address, whatever the picker is on', async () => {
    listExpenses.mockResolvedValue([]);
    address.search = { day: '2026-12-03', branch: 'shop-2' };
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaffContext.Provider value={{ me: admin, branch }}>
          <ExpenseRecords />
        </StaffContext.Provider>
      </QueryClientProvider>,
    );
    await screen.findByRole('region', { name: 'Expense records' });
    await vi.waitFor(() => expect(listExpenses).toHaveBeenCalled());
    expect(listExpenses.mock.calls[0]?.[0]).toMatchObject({ branchIds: ['shop-2'], from: '2026-12-03', to: '2026-12-03' });
    address.search = {};
  });
});

describe('the explanation names the share and what it is taken from (#1065)', () => {
  it('after expenses: the sum, then the share of profit after expenses', async () => {
    answer({ savings_rate_bp: 1250, savings_basis: 'after', total_sold_minor: 100000, daily_profit_minor: 40000, day_expenses_minor: 8000, available_minor: 32000, suggested_minor: 4000 });
    listSavings.mockResolvedValue([]);
    open();
    expect((await why()).textContent).toBe('Profit UGX 40,000, minus expenses UGX 8,000 = UGX 32,000. 12.5% of profit after expenses is UGX 4,000.');
  });

  it('before expenses: the expenses are named but not taken off, and the share is of profit before expenses', async () => {
    answer({ savings_rate_bp: 3000, savings_basis: 'before', total_sold_minor: 100000, daily_profit_minor: 40000, day_expenses_minor: 8000, available_minor: 40000, suggested_minor: 12000 });
    listSavings.mockResolvedValue([]);
    open();
    const line = await why();
    expect(line.textContent).toBe('Profit UGX 40,000; expenses UGX 8,000 are not taken off first. 30% of profit before expenses is UGX 12,000.');
    expect(within(line).queryByRole('link')).toBeNull();
    expect(line.textContent).not.toMatch(/[\u2013\u2014]/);
  });

  it('before expenses with no profit: says so without blaming the expenses or linking to them', async () => {
    answer({ savings_basis: 'before', total_sold_minor: 90000, daily_profit_minor: 0, day_expenses_minor: 5000, available_minor: 0, suggested_minor: 0 });
    listSavings.mockResolvedValue([]);
    open();
    const line = await why();
    expect(line.textContent).toContain('Nothing to suggest today. There is no profit today. Savings are 50% of profit before expenses.');
    expect(line.textContent).toContain('You can still type an amount to save below.');
    expect(within(line).queryByRole('link')).toBeNull();
  });

  it('after expenses with nothing left: the reason, then the share in words', async () => {
    answer({ total_sold_minor: 90000, daily_profit_minor: 30000, day_expenses_minor: 45000, available_minor: 0, suggested_minor: 0 });
    listSavings.mockResolvedValue([]);
    open();
    expect((await why()).textContent).toContain('Profit UGX 30,000 is less than expenses UGX 45,000. Savings are 50% of profit after expenses.');
  });

  it('the limit under the amount follows the basis', async () => {
    const { capWords, nowAboveWords } = await import('./savings-state');
    const before = { ...base, savings_basis: 'before' as const, daily_profit_minor: 40000, day_expenses_minor: 8000, available_minor: 40000 };
    expect(capWords(before, today, today)).toBe("You can save at most UGX 40,000 today (the day's profit before expenses).");
    expect(nowAboveWords({ ...before, available_minor: 30000, existing_id: 'sv-1', existing_amount_minor: 35000 })).toBe("Saved UGX 35,000; the day's profit is now UGX 30,000.");
  });
});

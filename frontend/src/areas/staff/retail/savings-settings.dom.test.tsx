// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RetailError, businessToday, isWaiting, retail, type SavingsSettingsChange } from '../../../api/retail';
import { createMockRetail, mockMe, setMockOwner, setMockProfitAccess } from '../../../api/retail-mock';
import { router as appRouter } from '../../../app/router';
import { StaffContext } from '../context';
import { STALE_TEXT } from './ui';

// The Owner's Savings card on Retail settings (issue #1065, ADR-080 decision 7): the share of profit to save in percent and
// what it is taken from, saved through PATCH /settings under If-Match, for the Owner only. Fabricated figures.

vi.setConfig({ testTimeout: 20000 });

const settings = { version: 4, savings_rate_bp: 5000, savings_basis: 'after' as 'after' | 'before' };
const conflict = { next: false };
const savingsSettings = vi.fn(async () => ({ ...settings }));
const changeSavingsSettings = vi.fn(async (change: SavingsSettingsChange, version: number) => {
  if (conflict.next || version !== settings.version) {
    conflict.next = false;
    settings.version += 1;
    throw new RetailError('Changed by someone else', 409, 'version_conflict');
  }
  Object.assign(settings, change, { version: settings.version + 1 });
  return { ...settings };
});

const { SavingsSettings } = await import('./savings-settings');
const { bpToPercent, exampleSuggestion, percentToBp } = await import('./savings-state');
const { RetailSettings } = await import('./settings');

const owner = { ...mockMe('admin'), is_owner: true };

beforeEach(() => {
  Object.assign(settings, { version: 4, savings_rate_bp: 5000, savings_basis: 'after' });
  savingsSettings.mockClear();
  changeSavingsSettings.mockClear();
  conflict.next = false;
  Object.assign(retail, { savingsSettings, changeSavingsSettings });
});

afterEach(() => cleanup());

function open(me: ReturnType<typeof mockMe> = owner) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch: '00000000-0000-4000-8000-0000000000a1' }}>
        <SavingsSettings />
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
}

const share = () => screen.getByLabelText(/Share of profit to save/) as HTMLInputElement;

describe('the share typed as a percent (#1065)', () => {
  it('takes 0 to 100, whole or with one decimal, as basis points', () => {
    expect(percentToBp('50')).toBe(5000);
    expect(percentToBp('12.5')).toBe(1250);
    expect(percentToBp(' 0 ')).toBe(0);
    expect(percentToBp('100')).toBe(10000);
    expect(percentToBp('12,5')).toBe(1250);
    expect(percentToBp('12.55')).toBeNull();
    expect(percentToBp('101')).toBeNull();
    expect(percentToBp('-5')).toBeNull();
    expect(percentToBp('')).toBeNull();
    expect(bpToPercent(1250)).toBe('12.5');
    expect(bpToPercent(5000)).toBe('50');
  });

  it('works the example out as the server does', () => {
    expect(exampleSuggestion(100000, 30000, 5000, 'after')).toBe(35000);
    expect(exampleSuggestion(100000, 30000, 5000, 'before')).toBe(50000);
    expect(exampleSuggestion(20000, 30000, 5000, 'after')).toBe(0);
  });
});

describe('the Savings card on Retail settings (#1065)', () => {
  it('is not shown to an administrator who is not the owner, nor to a seller', () => {
    open(mockMe('admin'));
    expect(screen.queryByRole('form', { name: 'Savings' })).toBeNull();
    cleanup();
    open(mockMe('sales'));
    expect(screen.queryByRole('form', { name: 'Savings' })).toBeNull();
  });

  it('shows the saved share and basis, today\'s rule by default, with no save bar until something changes', async () => {
    open();
    await screen.findByRole('form', { name: 'Savings' });
    expect(share().value).toBe('50');
    expect(screen.getByRole('radio', { name: "Profit after the day's expenses" }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByTestId('savings-example').textContent).toBe(
      'For example, on a day with profit UGX 100,000 and expenses UGX 30,000, the suggestion is 50% of profit after expenses: UGX 35,000.',
    );
    expect(screen.queryByRole('button', { name: 'Save savings settings' })).toBeNull();
    // Review of #1066: the hint names both figures the Owner can choose.
    expect(screen.getByRole('form', { name: 'Savings' }).textContent).toContain(
      'No one can save more than the figure you choose below (profit after or before expenses).',
    );
  });

  it('saves a new share and basis with the version it read, and the example follows before saving', async () => {
    open();
    await screen.findByRole('form', { name: 'Savings' });
    fireEvent.change(share(), { target: { value: '30' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Profit before expenses' }));
    expect(screen.getByTestId('savings-example').textContent).toContain('30% of profit before expenses: UGX 30,000.');
    expect(screen.getByTestId('savings-settings-bar')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save savings settings' }));
    await waitFor(() => expect(changeSavingsSettings).toHaveBeenCalledTimes(1));
    expect(changeSavingsSettings).toHaveBeenCalledWith({ savings_rate_bp: 3000, savings_basis: 'before' }, 4);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save savings settings' })).toBeNull());
    expect(share().value).toBe('30');
  });

  it('sends nothing for a share above 100 or with two decimals, and says why under the field', async () => {
    open();
    await screen.findByRole('form', { name: 'Savings' });
    fireEvent.change(share(), { target: { value: '12.55' } });
    fireEvent.blur(share());
    expect(await screen.findByText(/Enter a share from 0 to 100/)).toBeTruthy();
    const save = screen.getByRole('button', { name: 'Save savings settings' });
    expect(save.getAttribute('data-not-ready')).toBe('true');
    fireEvent.click(save);
    fireEvent.change(share(), { target: { value: '101' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save savings settings' }));
    expect(changeSavingsSettings).not.toHaveBeenCalled();
  });

  it('a save over someone else\'s change says so in plain words and shows the saved values again', async () => {
    open();
    await screen.findByRole('form', { name: 'Savings' });
    conflict.next = true;
    fireEvent.change(share(), { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save savings settings' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Someone else changed the settings/);
    await waitFor(() => expect(share().value).toBe('50'));
  });

  it('writes no dash in what it says', async () => {
    const { container } = open();
    await screen.findByRole('form', { name: 'Savings' });
    expect(container.textContent).not.toMatch(/[\u2013\u2014]/);
  });
});

describe('the Savings card against the mock (#1065, review of #1066)', () => {
  it('an owner who sets 30% before expenses gets a suggestion that follows, and a saved day keeps its own share', async () => {
    setMockProfitAccess(true);
    const mock = createMockRetail();
    Object.assign(retail, mock);
    const branch = '00000000-0000-4000-8000-0000000000a1';
    const today = businessToday();
    const products = await mock.listProducts({ branchId: branch });
    await mock.createSale({ branch_id: branch, payment_method: 'cash', lines: [{ product_id: products[2]?.id ?? '', qty: '3' }] }, 'k-sav-sale');
    const categories = await mock.listExpenseCategories({ activeOnly: true });
    const category = categories.find((c) => c.active !== false && (c.items ?? []).some((i) => i.active !== false && !i.requires_explanation));
    const item = (category?.items ?? []).find((i) => i.active !== false && !i.requires_explanation);
    const spent = await mock.createExpense({ branch_id: branch, business_date: today, category_id: category?.id ?? '', item_id: item?.id ?? '', amount_minor: 1000 }, 'k-sav-exp');
    expect(isWaiting(spent)).toBe(false);

    const was = await mock.savingsSuggestion({ branchId: branch, date: today });
    const profit = was.daily_profit_minor ?? 0;
    expect(profit).toBeGreaterThan(1000);
    expect(was.savings_rate_bp).toBe(5000);
    expect(was.savings_basis).toBe('after');
    expect(was.suggested_minor).toBe(Math.round((profit - 1000) / 2));

    open();
    await screen.findByRole('form', { name: 'Savings' });
    expect(share().value).toBe('50');
    fireEvent.change(share(), { target: { value: '30' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Profit before expenses' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save savings settings' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save savings settings' })).toBeNull());
    expect(share().value).toBe('30');
    expect(await mock.savingsSettings()).toEqual({ savings_rate_bp: 3000, savings_basis: 'before', version: 2 });

    const now = await mock.savingsSuggestion({ branchId: branch, date: today });
    expect(now.savings_rate_bp).toBe(3000);
    expect(now.savings_basis).toBe('before');
    expect(now.available_minor).toBe(profit);
    expect(now.suggested_minor).toBe(Math.round((profit * 3000) / 10000));

    // A stale version is refused as the server does.
    const stale = await mock.changeSavingsSettings({ savings_rate_bp: 4000, savings_basis: 'after' }, 1).catch((e: unknown) => e);
    expect((stale as RetailError).status).toBe(409);
  });
});

describe('the Savings card beside the other Retail settings (review of #1066)', () => {
  afterEach(() => setMockOwner(true));

  it('a capabilities save and then a savings save on the same page both go through, with no false 409', async () => {
    setMockProfitAccess(true);
    setMockOwner(true);
    const mock = createMockRetail();
    Object.assign(retail, mock);
    const reads = vi.spyOn(retail, 'savingsSettings');
    const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/retail/settings'] }) });
    render(
      <RouterContextProvider router={router}>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <StaffContext.Provider value={{ me: owner, branch: '00000000-0000-4000-8000-0000000000a1' }}>
            <RetailSettings />
          </StaffContext.Provider>
        </QueryClientProvider>
      </RouterContextProvider>,
    );
    await screen.findByRole('form', { name: 'Savings' }, { timeout: 10000 });
    expect(reads).toHaveBeenCalledTimes(1);
    // The About row is at the bottom of Retail settings too (#1097, FR-TEN-13).
    expect(screen.getByRole('region', { name: 'About this app' }).textContent).toContain('Version 0.1.0 (dev build)');

    // The capabilities card loads from its own read, which can land after the Savings card's: wait for it too.
    const shops = await screen.findByRole('group', { name: 'Stock in other shops' }, { timeout: 10000 });
    fireEvent.click(within(shops).getByRole('checkbox'));
    fireEvent.click(within(shops).getByRole('button', { name: 'Save' }));
    // The capabilities save moved the shared settings version, so the Savings card reads it again.
    await waitFor(() => expect(reads).toHaveBeenCalledTimes(2), { timeout: 5000 });
    expect((await mock.capabilities()).capabilities.other_shops_stock).toBe(false);

    await waitFor(() => expect(share().value).toBe('50'));
    fireEvent.change(share(), { target: { value: '30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save savings settings' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save savings settings' })).toBeNull());
    expect(screen.queryByText(/Someone else changed the settings/)).toBeNull();
    expect(await mock.savingsSettings()).toEqual({ savings_rate_bp: 3000, savings_basis: 'after', version: 3 });
    // And the other way round: the capabilities cards hold the version the savings save moved to.
    expect((await mock.capabilities()).version).toBe(3);
  });

  it('a save in one card keeps what is typed in the others, and each later save goes through with no 409', async () => {
    setMockProfitAccess(true);
    setMockOwner(true);
    const mock = createMockRetail();
    Object.assign(retail, mock);
    const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/retail/settings'] }) });
    render(
      <RouterContextProvider router={router}>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <StaffContext.Provider value={{ me: owner, branch: '00000000-0000-4000-8000-0000000000a1' }}>
            <RetailSettings />
          </StaffContext.Provider>
        </QueryClientProvider>
      </RouterContextProvider>,
    );
    await screen.findByRole('form', { name: 'Savings' }, { timeout: 10000 });
    // Both wordings of a 409: the Savings card's own and the capabilities cards' STALE_TEXT (review of #1066, issue #1074).
    const staleWords = /Someone else changed|changed by someone else/;
    expect(STALE_TEXT).toMatch(staleWords);
    const stale = () => screen.queryByText(staleWords);

    // Type 30 in the share box, then save Other shops: the share box still reads 30.
    fireEvent.change(share(), { target: { value: '30' } });
    // The capabilities card loads from its own read, which can land after the Savings card's: wait for it too.
    const shops = await screen.findByRole('group', { name: 'Stock in other shops' }, { timeout: 10000 });
    fireEvent.click(within(shops).getByRole('checkbox'));
    fireEvent.click(within(shops).getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect((await mock.capabilities()).capabilities.other_shops_stock).toBe(false));
    await waitFor(() => expect(screen.getByText('Stock in other shops setting saved')).toBeTruthy());
    expect(share().value).toBe('30');

    // Type in the slow movers card too, then save the share: it goes through, and the slow movers typing stays.
    const months = screen.getByLabelText(/Slow when the stock lasts more than/) as HTMLInputElement;
    fireEvent.change(months, { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save savings settings' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save savings settings' })).toBeNull());
    expect(stale()).toBeNull();
    expect(share().value).toBe('30');
    expect((await mock.savingsSettings()).savings_rate_bp).toBe(3000);
    expect(months.value).toBe('7');

    // After the Savings save, a capabilities change saves too, with no "Someone else changed".
    const slow = screen.getByRole('group', { name: 'Slow movers on Stock health' });
    fireEvent.click(within(slow).getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect((await mock.capabilities()).capabilities.slow_mover_months).toBe(7));
    expect(stale()).toBeNull();
    expect(within(slow).queryByRole('alert')).toBeNull();
    expect(share().value).toBe('30');
    expect((await mock.capabilities()).version).toBe(4);
  });

  it('the mock refuses a change from anyone but the owner, as the server does', async () => {
    setMockOwner(false);
    const mock = createMockRetail();
    const refused = await mock.changeSavingsSettings({ savings_rate_bp: 3000, savings_basis: 'after' }, 1).catch((e: unknown) => e);
    expect((refused as RetailError).status).toBe(403);
    expect((refused as RetailError).code).toBe('owner_only');
    expect(await mock.savingsSettings()).toEqual({ savings_rate_bp: 5000, savings_basis: 'after', version: 1 });
  });
});

// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { businessToday, isWaiting, retail, type Expense } from '../../../api/retail';
import { createMockRetail, mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';

// Edit and Delete an expense as in the owner's old app (issue #830): Delete asks "Delete this expense?" first and voids it, a reason
// shorter than five characters kept after the plain default; Edit opens the expense form filled in, and Save changes is one call
// (POST /retail/expenses/{id}/replace) that voids the old one and saves the new one naming it, with the toast "Expense updated". A
// refusal changes nothing and keeps the form. The retail adapter is the fabricated mock; names and amounts are fabricated.

vi.setConfig({ testTimeout: 20000 });

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
});

const { EditExpense, EditFromAddress, ExpenseActions, editExpenseSearch } = await import('./expenses');
const { VoidAction } = await import('./cash-ui');
const { DoneToast, doneToasts } = await import('./toast');
const { EXPENSE_DELETE_REASON, deleteExpenseReason } = await import('./expenses-state');

const admin = mockMe('admin');
const branch = admin.branches?.[0]?.id ?? '';

beforeEach(() => {
  Object.assign(retail, createMockRetail());
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

function screenOf(me: ReturnType<typeof mockMe>, node: ReactElement) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } }, mutationCache: doneToasts() })}>
      <StaffContext.Provider value={{ me, branch }}>{node}</StaffContext.Provider>
      <DoneToast />
    </QueryClientProvider>,
  );
}

const toastText = () => document.querySelector('.toast-success')?.textContent ?? null;

/** A fabricated expense of 7,000 on an item that needs no explanation, saved through the mock. */
async function expense(): Promise<Expense> {
  const categories = await retail.listExpenseCategories({ activeOnly: true });
  const category = categories.find((c) => c.active !== false && (c.items ?? []).some((i) => i.active !== false && !i.requires_explanation));
  const item = (category?.items ?? []).find((i) => i.active !== false && !i.requires_explanation);
  const saved = await retail.createExpense({ branch_id: branch, business_date: businessToday(), category_id: category?.id ?? '', item_id: item?.id ?? '', amount_minor: 7000 }, 'k-edit-expense');
  if (isWaiting(saved)) throw new Error('the fabricated expense should not wait');
  return saved;
}

const all = () => retail.listExpenses({ branchIds: [branch], includeVoided: true });

describe('Delete and Edit name the day the server says the void lands on (issue #1132)', () => {
  it('words the question from void_lands_on, and says nothing when the server sent no day', async () => {
    const row = { ...(await expense()), business_date: '2026-11-30', void_lands_on: '2026-12-15' };
    screenOf(admin, <ExpenseActions row={row} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete this expense' }));
    expect(screen.getByTestId('delete-expense-question').textContent).toContain("It comes off today's cash book (15 Dec 2026), not that of 30 Nov 2026");
    cleanup();
    screenOf(admin, <EditExpense row={{ ...row, void_lands_on: '2026-11-30' }} onDone={() => undefined} />);
    expect(screen.getByTestId('edit-expense-lands-on').textContent).toBe('Saving deletes the old expense. It comes off the cash book of 30 Nov 2026, the day it is dated.');
    cleanup();
    screenOf(admin, <ExpenseActions row={{ ...row, void_lands_on: undefined }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete this expense' }));
    expect(screen.getByTestId('delete-expense-question').textContent).not.toContain('It comes off');
  });

  it('names the savings or the bank, never the cash book or banking, for an expense the drawer never paid', async () => {
    const row = { ...(await expense()), business_date: '2026-11-30', void_lands_on: '2026-11-30' };
    for (const [from, words] of [
      ['savings', "It comes off the shop's savings on 30 Nov 2026."],
      ['bank', 'It comes off the bank on 30 Nov 2026.'],
    ] as const) {
      screenOf(admin, <ExpenseActions row={{ ...row, paid_from: from }} />);
      fireEvent.click(screen.getByRole('button', { name: 'Delete this expense' }));
      const question = screen.getByTestId('delete-expense-question').textContent ?? '';
      expect(question).toContain(words);
      expect(question).not.toContain('cash book');
      expect(question).not.toContain('banked');
      cleanup();
      screenOf(admin, <EditExpense row={{ ...row, paid_from: from }} onDone={() => undefined} />);
      expect(screen.getByTestId('edit-expense-lands-on').textContent).toBe(`Saving deletes the old expense. ${words}`);
      cleanup();
    }
  });

  it('words a repayment void by how it was paid: mobile money is corrected on the day, bank comes off the bank', () => {
    const run = vi.fn().mockResolvedValue({});
    for (const [from, words] of [
      ['mobile_money', 'It is corrected on 30 Nov 2026.'],
      ['bank', 'It comes off the bank on 30 Nov 2026.'],
      ['cash', 'It comes off the cash book of 30 Nov 2026, the day it is dated.'],
    ] as const) {
      screenOf(admin, <VoidAction what="repayment" run={run} day="2026-11-30" landsOn="2026-11-30" from={from} />);
      fireEvent.click(screen.getByRole('button', { name: 'Void' }));
      const said = screen.getByTestId('void-lands-on').textContent ?? '';
      expect(said).toBe(words);
      if (from !== 'cash') expect(said).not.toContain('cash book');
      cleanup();
    }
  });
});

describe('Delete an expense (issue #830)', () => {
  it('asks first, and only Yes voids it, keeping it marked Voided', async () => {
    const row = await expense();
    const voidSpy = vi.spyOn(retail, 'voidExpense');
    const deleted = vi.fn();
    screenOf(admin, <ExpenseActions row={row} onDeleted={deleted} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete this expense' }));
    expect(screen.getByTestId('delete-expense-question').textContent).toMatch(/^Delete this expense\? It stops counting in the cash book/);
    expect(voidSpy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(screen.getByRole('button', { name: 'Delete this expense' }).getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Delete this expense' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete it' }));
    await waitFor(() => expect(deleted).toHaveBeenCalledTimes(1));
    expect(voidSpy).toHaveBeenCalledWith(row.id, EXPENSE_DELETE_REASON, expect.any(String));
    const kept = (await all()).find((e) => e.id === row.id);
    expect(kept?.voided).toBe(true);
    expect(kept?.void_reason).toBe(EXPENSE_DELETE_REASON);
  });

  it('keeps a short typed reason after the plain default, so the void always has a full reason (review of #830)', async () => {
    expect(deleteExpenseReason('')).toBe(EXPENSE_DELETE_REASON);
    expect(deleteExpenseReason(' dup ')).toBe(`${EXPENSE_DELETE_REASON}: dup`);
    expect(deleteExpenseReason('Entered twice')).toBe('Entered twice');
    const row = await expense();
    const voidSpy = vi.spyOn(retail, 'voidExpense');
    screenOf(admin, <ExpenseActions row={row} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete this expense' }));
    fireEvent.change(screen.getByLabelText('Why? (optional)'), { target: { value: 'dup' } });
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete it' }));
    await waitFor(() => expect(voidSpy).toHaveBeenCalledWith(row.id, `${EXPENSE_DELETE_REASON}: dup`, expect.any(String)));
  });

  it('offers Edit only to someone who may also record expenses there', async () => {
    const row = await expense();
    const voidOnly = { ...admin, permissions: (admin.permissions ?? []).filter((p) => p !== 'retail.expense.record') };
    screenOf(voidOnly, <ExpenseActions row={row} />);
    expect(screen.queryByRole('button', { name: 'Edit this expense' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Delete this expense' })).toBeTruthy();
  });

  it('opens the form page on the expense from Edit (issue #1142): its id, shop and day in the address', async () => {
    const row = await expense();
    expect(editExpenseSearch(row)).toEqual({ edit: row.id, branch: row.branch_id, day: row.business_date });
    screenOf(admin, <ExpenseActions row={row} />);
    expect(screen.getByRole('button', { name: 'Edit this expense' })).toBeTruthy();
    // Edit no longer opens the form inside the card: the card stays as it is.
    expect(screen.queryByLabelText('Amount')).toBeNull();
  });
});

describe('Edit an expense (issue #830)', () => {
  it('fills the form in; Save changes is one call that voids the old one and saves the new one naming it, with one toast', async () => {
    const row = await expense();
    const replaceSpy = vi.spyOn(retail, 'replaceExpense');
    const voidSpy = vi.spyOn(retail, 'voidExpense');
    const createSpy = vi.spyOn(retail, 'createExpense');
    screenOf(admin, <EditExpense row={row} onDone={() => undefined} />);
    const amount = (await screen.findByLabelText('Amount')) as HTMLInputElement;
    expect(amount.value).toBe('7,000');
    await waitFor(() => expect(screen.getByTestId('expense-item-chosen').textContent).toBe(`Chosen: ${row.item_name}`));
    fireEvent.change(amount, { target: { value: '6500' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes UGX 6,500' }));
    await waitFor(() => expect(replaceSpy).toHaveBeenCalledTimes(1));
    expect(replaceSpy.mock.calls[0]?.[0]).toBe(row.id);
    expect(replaceSpy.mock.calls[0]?.[1]).toMatchObject({ amount_minor: 6500, item_id: row.item_id });
    expect(voidSpy).not.toHaveBeenCalled();
    expect(createSpy).not.toHaveBeenCalled();
    await waitFor(() => expect(toastText()).toBe('Expense of UGX 6,500 updated'));
    const rows = await all();
    expect(rows.find((e) => e.id === row.id)?.voided).toBe(true);
    const fresh = rows.filter((e) => !e.voided && /^Replaces the .* entry of .*, edited\.$/.test(e.explanation ?? ''));
    expect(fresh.map((e) => e.amount_minor)).toEqual([6500]);
  });

  it('changes nothing when the edit is refused, and keeps the form with the reason', async () => {
    const row = await expense();
    vi.spyOn(retail, 'replaceExpense').mockRejectedValue(Object.assign(new Error('This amount needs an administrator\'s approval, so it cannot be edited in place. Delete the expense and record it again.'), { code: 'edit_needs_approval' }));
    screenOf(admin, <EditExpense row={row} onDone={() => undefined} />);
    await waitFor(() => expect(screen.getByTestId('expense-item-chosen').textContent).toBe(`Chosen: ${row.item_name}`));
    fireEvent.click(screen.getByRole('button', { name: /^Save changes/ }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/needs an administrator's approval/);
    expect(screen.getByRole('button', { name: /^Save changes/ })).toBeTruthy();
    expect((await all()).find((e) => e.id === row.id)?.voided).toBe(false);
    expect(toastText()).toBeNull();
  });
});

describe('the form page opened on an expense (issue #1142)', () => {
  it('finds the expense again by its shop and day after a reload, and leaves the page once saved', async () => {
    const row = await expense();
    const done = vi.fn();
    screenOf(admin, <EditFromAddress id={row.id ?? ''} day={row.business_date} branch={row.branch_id} onDone={done} />);
    const amount = (await screen.findByLabelText('Amount')) as HTMLInputElement;
    expect(amount.value).toBe('7,000');
    await waitFor(() => expect(screen.getByTestId('expense-item-chosen').textContent).toBe(`Chosen: ${row.item_name}`));
    fireEvent.click(screen.getByRole('button', { name: /^Save changes/ }));
    await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
    // Still the form, never "deleted", while the page is being left: the old expense is now voided on the server.
    expect(screen.queryByText('This expense was deleted, so it cannot be changed.')).toBeNull();
  });

  it('says so in words when the address names no day or an expense that is not there', async () => {
    screenOf(admin, <EditFromAddress id="nope" />);
    expect(screen.getByRole('alert').textContent).toContain('Open the expense again from the expense records');
    cleanup();
    screenOf(admin, <EditFromAddress id="nope" day="2026-11-30" branch={branch} />);
    expect((await screen.findByRole('alert')).textContent).toContain('not on its day any more');
  });
});

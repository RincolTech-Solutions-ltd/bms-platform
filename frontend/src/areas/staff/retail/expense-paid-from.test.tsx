import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { businessToday, daysBefore, type Expense, type ExpenseCategory } from '../../../api/retail';
import { branch, page, pageAs, sessionOf } from './cashbook-test-utils';
import { entryDate } from './cash-state';
import { ExpenseForm, ExpenseRecords } from './expenses';
import { PAID_FROM_LABELS, draftOfExpense, paidFromChoices, paidFromWords, planExpense } from './expenses-state';
import { PROFIT, WITHDRAWAL_RECORD } from './permissions';
import { SavingsSpending } from './savings';
import { showRange } from '../../../app/ui/PeriodPicker';
import { showDate } from './transfers';

// Issue #1134 (ADR-167): an expense is paid from the shop's cash (the default), the shop's savings or the bank. Fabricated data.

const today = businessToday();
const categories: ExpenseCategory[] = [
  { id: 'c1', name: 'Premises', active: true, version: 1, items: [{ id: 'i1', name: 'Shop rent', requires_explanation: false, active: true, version: 1 }] },
];
const base = { branchId: branch, entry: entryDate(false, today, '', today), categoryId: 'c1', itemId: 'i1', partyId: '', amount: '4,000', explanation: '' };

describe('paid from rules', () => {
  it('sends paid_from only for savings or bank, so a shop cash expense is sent as before', () => {
    expect('paid_from' in planExpense(base, categories).request).toBe(false);
    expect('paid_from' in planExpense({ ...base, paidFrom: 'cash' }, categories).request).toBe(false);
    expect(planExpense({ ...base, paidFrom: 'savings' }, categories).request.paid_from).toBe('savings');
    expect(planExpense({ ...base, paidFrom: 'bank' }, categories).request.paid_from).toBe('bank');
  });

  it('names the source on an edit even when it is shop cash, so moving it back to the drawer is sent', () => {
    expect(planExpense({ ...base, paidFrom: 'cash', editing: true }, categories).request.paid_from).toBe('cash');
    expect(planExpense({ ...base, paidFrom: 'savings', editing: true }, categories).request.paid_from).toBe('savings');
  });

  it('offers shop cash always, savings with profit access and the bank with the withdrawal permission', () => {
    expect(paidFromChoices({ savings: false, bank: false })).toEqual(['cash']);
    expect(paidFromChoices({ savings: true, bank: false })).toEqual(['cash', 'savings']);
    expect(paidFromChoices({ savings: true, bank: true })).toEqual(['cash', 'savings', 'bank']);
    expect(paidFromChoices({ savings: false, bank: true })).toEqual(['cash', 'bank']);
  });

  it('names the source in plain words, and nothing for shop cash', () => {
    expect(PAID_FROM_LABELS).toEqual({ cash: 'Shop cash', savings: 'Shop savings', bank: 'Bank' });
    expect(paidFromWords('savings')).toBe('from savings');
    expect(paidFromWords('bank')).toBe('from bank');
    expect(paidFromWords('cash')).toBe('');
    expect(paidFromWords(undefined)).toBe('');
  });

  it('opens an edited expense on the source it was paid from', () => {
    const e: Expense = { id: 'x1', branch_id: branch, business_date: today, category_id: 'c1', item_id: 'i1', amount_minor: 4000, voided: false, paid_from: 'savings' };
    expect(draftOfExpense(e).paidFrom).toBe('savings');
    expect(draftOfExpense({ ...e, paid_from: undefined }).paidFrom).toBe('cash');
  });
});

describe('paid from on the form and the list', () => {
  const clientWith = () => {
    const client = new QueryClient();
    client.setQueryData(['retail', 'expense-categories', true], categories);
    client.setQueryData(['retail', 'cash-parties'], []);
    return client;
  };

  it('shows the owner Paid from with Shop cash chosen, and shows a person with shop cash only no choice', () => {
    const owner = page('admin', <ExpenseForm branchId={branch} />, clientWith());
    expect(owner).toContain('Paid from');
    expect(owner).toContain('Shop cash');
    expect(owner).toContain('Shop savings');
    expect(owner).toContain('Bank');
    expect(owner).toMatch(/aria-checked="true"[^>]*>Shop cash|data-state="on"[^>]*>Shop cash/);

    const cashOnly = pageAs(sessionOf('admin', [PROFIT, WITHDRAWAL_RECORD]), <ExpenseForm branchId={branch} />, clientWith());
    expect(cashOnly).not.toContain('Paid from');
    expect(cashOnly).not.toContain('Shop savings');
  });

  it('keeps and shows the source of an edited expense the person may not choose, never turning it into shop cash', () => {
    const replaces: Expense = { id: 'x1', branch_id: branch, business_date: today, category_id: 'c1', item_id: 'i1', amount_minor: 4000, voided: false, paid_from: 'savings' };
    const out = pageAs(sessionOf('admin', [PROFIT]), <ExpenseForm branchId={branch} replaces={replaces} />, clientWith());
    expect(out).toContain('data-testid="expense-paid-from-kept">Shop savings<');
    expect(out).not.toContain('role="radio"');
    // The owner sees the choice with the expense's own source chosen.
    const owner = page('admin', <ExpenseForm branchId={branch} replaces={replaces} />, clientWith());
    expect(owner).toMatch(/aria-checked="true"[^>]*>Shop savings|data-state="on"[^>]*>Shop savings/);
  });

  it('offers the bank without savings to a person without profit access', () => {
    const out = pageAs(sessionOf('admin', [PROFIT]), <ExpenseForm branchId={branch} />, clientWith());
    expect(out).toContain('Paid from');
    expect(out).not.toContain('Shop savings');
    expect(out).toContain('>Bank<');
  });

  it('says from savings or from bank on the list, and nothing more for shop cash', () => {
    const client = new QueryClient();
    const rows: Expense[] = [
      { id: 'x1', branch_id: branch, business_date: today, amount_minor: 4000, category_name: 'Premises', item_name: 'Shop rent', voided: false, paid_from: 'savings' },
      { id: 'x2', branch_id: branch, business_date: today, amount_minor: 5000, category_name: 'Staff', item_name: 'Salary', voided: false, paid_from: 'bank' },
      { id: 'x3', branch_id: branch, business_date: today, amount_minor: 600, category_name: 'Transport', item_name: 'Fuel', voided: false, paid_from: 'cash' },
    ];
    client.setQueryData(['retail', 'expenses', [branch], daysBefore(today, 29), today], rows);
    const out = page('admin', <ExpenseRecords />, client);
    expect(out).toContain('from savings');
    expect(out).toContain('from bank');
    expect(out).not.toContain('from cash');
  });
});

describe('spent from savings', () => {
  it('lists what was spent from savings with its total and what the savings hold now', () => {
    const client = new QueryClient();
    const from = daysBefore(today, 29);
    client.setQueryData(['retail', 'savings-report', [branch], from, today], {
      currency: 'UGX', from, to: today, items: [], covers: { count: 1, of: 3, every: false, open_only: false, branch_closed: false, people: 'everyone', branch: 'Test Shop One' }, spent_minor: 9000, balance_minor: 1000,
      spending: [
        { expense_id: 'x1', branch_id: branch, business_date: today, category_name: 'Premises', item_name: 'Shop rent', amount_minor: 4000 },
        { expense_id: 'x2', branch_id: branch, business_date: today, category_name: 'Staff', item_name: 'Salary', amount_minor: 5000 },
      ],
    });
    const out = page('admin', <SavingsSpending scope={[branch]} from={from} to={today} />, client);
    expect(out).toContain('Spent from savings');
    // Issue #1513: a row for each, the sum in the head, and what the savings hold now as the last row.
    expect(out).toMatch(/Shop rent<\/span> <span class="list-row-meta">[^<]*Premises/);
    expect(out).toContain('UGX 9,000');
    // The shops and the days of the sum, from the answer itself (docs/ui-rules.md rule 54).
    expect(out).toContain(`<span class="covers">Test Shop One, ${showRange(from, today)}</span>`);
    expect(out).toMatch(new RegExp(`Left in savings</span> <span class="list-row-meta">${showDate(today)}</span></span> <span class="list-row-amount">UGX 1,000<`));
  });

  it('shows nothing when nothing was spent from savings', () => {
    const client = new QueryClient();
    const from = daysBefore(today, 29);
    client.setQueryData(['retail', 'savings-report', [branch], from, today], { currency: 'UGX', from, to: today, items: [], spending: [], spent_minor: 0 });
    expect(page('admin', <SavingsSpending scope={[branch]} from={from} to={today} />, client)).not.toContain('Spent from savings');
  });
});

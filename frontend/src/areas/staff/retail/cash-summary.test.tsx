import { beforeEach, describe, expect, it } from 'vitest';
import { businessToday, daysBefore, type CashDailyRow } from '../../../api/retail';
import { createMockRetail, setMockProfitAccess } from '../../../api/retail-mock';
import { DaysList } from './cash-summary';
import { cashPeriodTotals, dayClosing, dayFlagWords, dayInOut } from './cash-state';
import { showDate } from './transfers';
import { money } from './ui';
import { branch, otherBranch, page } from './cashbook-test-utils';

const today = businessToday();
// What a cashier is sent: takings, voids and the figures before restock cost and savings.
const cashierRow: CashDailyRow = {
  branch_id: branch, business_date: today, cash_takings_minor: 200000, cash_sale_voids_minor: 10000, expense_voids_minor: 0, advance_voids_minor: 0, repayment_voids_minor: 0,
  banking_voids_minor: 0, withdrawal_voids_minor: 0, expenses_minor: 30000, advances_out_minor: 0, repayments_in_minor: 5000, withdrawals_in_minor: 0, banked_minor: 100000,
  cash_expected_minor: 165000, ledger_basis: true, historical: false,
};
const adminRow: CashDailyRow = {
  ...cashierRow, opening_minor: 50000, closing_minor: 80000, other_movements_minor: 0, cash_purchases_minor: 20000, savings_minor: 25000, savings_voids_minor: 4000,
  expected_to_bank_minor: 120000, unbanked_running_minor: 20000, daily_profit_minor: 60000,
};

describe('cash summary', () => {
  it('shows a cashier the lines the server sent and none of the figures it left out', () => {
    const out = page('cashier', <DaysList rows={[cashierRow]} />);
    expect(out).toContain('Cash sales and payments');
    expect(out).toContain('UGX 200,000');
    expect(out).toContain('Cash sales voided');
    expect(out).toContain('Expenses');
    expect(out).toContain('Advances paid out');
    expect(out).toContain('Advance repayments received');
    expect(out).toContain('Withdrawals from the bank');
    expect(out).toContain('Banked');
    expect(out).toContain('Cash expected');
    for (const hidden of ['Started the day with', 'should be in the shop', 'Other changes', 'Cash restocks', 'Savings set aside', 'Expected to bank', 'Unbanked so far', 'Profit for the day', 'Savings voided']) {
      expect(out).not.toContain(hidden);
    }
  });

  it('shows the extra lines only when present', () => {
    const out = page('admin', <DaysList rows={[adminRow]} />);
    for (const shown of ['Started the day with', 'Cash that should be in the shop', 'Other changes', 'Stock bought with cash, at buying price', 'Savings set aside', 'Expected to bank', 'Unbanked so far', 'Profit for the day', 'Savings voided']) {
      expect(out).toContain(shown);
    }
    expect(out).toContain('UGX 120,000');
  });

  it('leaves out void lines of zero and shows a day newest first', () => {
    const older: CashDailyRow = { ...cashierRow, business_date: daysBefore(today, 2) };
    const out = page('cashier', <DaysList rows={[older, cashierRow]} />);
    expect(out).not.toContain('Expenses voided');
    expect(out).not.toContain('Banking voided');
    expect(out.indexOf(showDate(today))).toBeGreaterThan(-1);
    expect(out.indexOf(showDate(today))).toBeLessThan(out.indexOf(showDate(daysBefore(today, 2))));
  });

  it('labels a day that did not come from the books as imported', () => {
    const imported: CashDailyRow = { ...cashierRow, business_date: daysBefore(today, 100), ledger_basis: false, historical: true };
    const out = page('cashier', <DaysList rows={[imported, cashierRow]} />);
    expect(out).toContain('Imported from the old app');
    expect((out.match(/Imported from the old app/g) ?? []).length).toBe(1);
  });

  it('draws every line of the day with no Show every line: the drill-down\'s day row opens it (issue #1164)', () => {
    const out = page('admin', <DaysList rows={[adminRow]} />);
    for (const line of ['Started the day with', 'Cash sales and payments', 'Banked', 'Cash that should be in the shop', 'Cash expected', 'Profit for the day']) expect(out).toContain(line);
    expect(out).not.toContain('Show every line');
    expect(out).not.toContain('Show less');
  });

  it('says a shortfall in words on the day card, from the flag and the amount the server sent (issue #1164)', () => {
    const out = page('admin', <DaysList rows={[{ ...adminRow, banking_flag: 'shortfall', banking_difference_minor: -20000 }]} />);
    expect(out).toContain('Shortfall: UGX 20,000 less than expected');
    expect(page('admin', <DaysList rows={[{ ...adminRow, banking_flag: 'ok' }]} />)).not.toContain('Shortfall');
  });

  it('says so when there is nothing in the period', () => {
    expect(page('cashier', <DaysList rows={[]} />)).toContain('No cash recorded');
  });
});

// JUSTIFICATION-A3: new test cases for the level totals of issue #1164; no existing test covers cashPeriodTotals.
// Issue #1164: the totals of a drill-down level, summed from the very day rows the server sent, so they match the days exactly.
describe('the totals of a Cash summary level (issue #1164)', () => {
  // A day kept in the books whose closing is its opening plus the cash in less the cash out, as CashFigures.Day works it.
  const booked: CashDailyRow = {
    ...adminRow, cash_takings_minor: 200000, cash_sale_voids_minor: 10000, expenses_minor: 30000, repayments_in_minor: 5000, banked_minor: 100000,
    cash_purchases_minor: 20000, savings_minor: 25000, savings_voids_minor: 4000, expense_voids_minor: 1000, withdrawals_in_minor: 7000, opening_minor: 50000, closing_minor: 82000,
  };

  it('puts every line of the day on the side it moves the cash, so opening plus in less out is the closing', () => {
    expect(dayInOut(booked)).toEqual({ inMinor: 200000 + 5000 + 7000 + 1000 + 4000, outMinor: 10000 + 30000 + 20000 + 25000 + 100000 });
    const flow = dayInOut(booked);
    expect((booked.opening_minor ?? 0) + (flow?.inMinor ?? 0) - (flow?.outMinor ?? 0)).toBe(booked.closing_minor);
  });

  it('adds the days up and closes on each shop\'s last day, added across shops', () => {
    const older = { ...booked, business_date: daysBefore(today, 1), closing_minor: 40000, cash_expected_minor: 1000 };
    const newer = { ...booked, business_date: today, closing_minor: 90000, cash_expected_minor: 2000 };
    const other = { ...booked, branch_id: otherBranch, business_date: today, closing_minor: 10000, cash_expected_minor: 3000 };
    const t = cashPeriodTotals([other, older, newer]);
    expect(t.days).toBe(2);
    expect(t.closingMinor).toBe(90000 + 10000);
    expect(t.expectedMinor).toBe(6000);
    expect(t.inMinor).toBe(3 * (dayInOut(booked)?.inMinor ?? 0));
    expect(t.outMinor).toBe(3 * (dayInOut(booked)?.outMinor ?? 0));
  });

  it('works out no cash in, cash out or closing for a reader the server sent none of the profit figures', () => {
    const t = cashPeriodTotals([cashierRow, { ...cashierRow, business_date: daysBefore(today, 1) }]);
    expect(t).toEqual({ days: 2, imported: 0, expectedMinor: 330000 });
  });

  it('leaves the closing out when a shop\'s last day has none (an imported day), and counts the imported days', () => {
    const imported = { ...booked, business_date: today, ledger_basis: false, historical: true, closing_minor: undefined };
    const t = cashPeriodTotals([{ ...booked, business_date: daysBefore(today, 1) }, imported]);
    expect(t.closingMinor).toBeUndefined();
    expect(t.imported).toBe(1);
  });

  it('says a shortfall or a surplus in words with the difference, and nothing when it matches', () => {
    expect(dayFlagWords({ ...adminRow, banking_flag: 'shortfall', banking_difference_minor: -20000 }, money)).toBe('Shortfall: UGX 20,000 less than expected');
    expect(dayFlagWords({ ...adminRow, banked_minor: 130000, banking_flag: 'surplus', banking_difference_minor: 10000 }, money)).toBe('Surplus: UGX 10,000 more than expected');
    expect(dayFlagWords({ ...adminRow, banking_flag: 'not_banked' }, money)).toBe('Not banked yet');
    expect(dayFlagWords({ ...adminRow, banking_flag: 'ok' }, money)).toBe('');
    expect(dayFlagWords(cashierRow, money)).toBe('');
  });

  // JUSTIFICATION-A3: new test cases for must-fix 1 and 2 of the review of #1165 (other changes, the server's banking difference).
  it('takes the amount the server sent beside the flag and never works it out from the lines (review of #1165)', () => {
    // A banking of an earlier day voided on this one: the lines say 100,000 banked less 4,000 voided against 120,000 expected,
    // but the banking report's own difference is the one the page shows, so the two pages cannot disagree.
    const voided = { ...adminRow, banking_voids_minor: 4000, banking_flag: 'shortfall' as const, banking_difference_minor: -1000 };
    expect(dayFlagWords(voided, money)).toBe('Shortfall: UGX 1,000 less than expected');
    // A flag sent with no amount says the flag alone, rather than an amount worked out here.
    expect(dayFlagWords({ ...adminRow, banking_flag: 'shortfall' }, money)).toBe('Shortfall: less banked than expected');
  });

  it('puts the ledger\'s other changes beside cash in and out, so opening plus in less out plus other is the closing', () => {
    // A manual journal of 3,000 to cash on hand on the day: the closing the lines explain is 82,000, the books hold 85,000.
    const journal = { ...booked, other_movements_minor: 3000 };
    expect(dayInOut(journal)).toEqual(dayInOut(booked));
    expect(dayClosing(journal)).toBe(85000);
    const t = cashPeriodTotals([journal]);
    expect(t.otherMinor).toBe(3000);
    expect(t.closingMinor).toBe(85000);
    expect((journal.opening_minor ?? 0) + (t.inMinor ?? 0) - (t.outMinor ?? 0) + (t.otherMinor ?? 0)).toBe(t.closingMinor);
  });

  it('carries other changes through a month: the next day opens on the books, and the month still adds up', () => {
    const first = { ...booked, business_date: daysBefore(today, 1), opening_minor: 50000, closing_minor: 82000, other_movements_minor: 3000 };
    // The next day opens on 85,000, the books' cash at the end of the first day, and has no other change.
    const second = { ...booked, business_date: today, opening_minor: 85000, closing_minor: 117000, other_movements_minor: 0 };
    const t = cashPeriodTotals([second, first]);
    expect(t.otherMinor).toBe(3000);
    expect(t.closingMinor).toBe(117000);
    expect((first.opening_minor ?? 0) + (t.inMinor ?? 0) - (t.outMinor ?? 0) + (t.otherMinor ?? 0)).toBe(t.closingMinor);
  });

  it('reads a cash line left out as unknown, never as 0, so no part of the cash in or out is shown as the whole', () => {
    const missing: CashDailyRow = { ...booked };
    delete missing.withdrawals_in_minor;
    expect(dayInOut(missing)).toBeUndefined();
    expect(cashPeriodTotals([missing, booked]).inMinor).toBeUndefined();
  });

  it('counts imported days as business days, as it counts every day, a day of two shops once', () => {
    const old: CashDailyRow = { ...booked, business_date: daysBefore(today, 40), ledger_basis: false, historical: true };
    delete old.closing_minor;
    delete old.other_movements_minor;
    const t = cashPeriodTotals([old, { ...old, branch_id: otherBranch }, booked]);
    expect(t.days).toBe(2);
    expect(t.imported).toBe(1);
    // A day from the old app has no books and so no other changes; the days kept in the books still give theirs.
    expect(t.otherMinor).toBe(0);
  });
});

describe('cash summary against the mock', () => {
  beforeEach(() => setMockProfitAccess(true));

  it('sends a cashier no figure that embeds savings, and an admin all of them; imported days are marked', async () => {
    const mock = createMockRetail();
    const from = daysBefore(today, 120);
    const admin = await mock.cashDaily({ from, to: today });
    const live = (admin.items ?? []).filter((r) => r.ledger_basis);
    expect(live.length).toBeGreaterThan(0);
    expect(live.every((r) => r.expected_to_bank_minor !== undefined && r.daily_profit_minor !== undefined && r.opening_minor !== undefined)).toBe(true);
    expect((admin.items ?? []).some((r) => r.ledger_basis === false && r.historical === true)).toBe(true);
    setMockProfitAccess(false);
    const cashier = await mock.cashDaily({ from, to: today });
    const hidden = ['opening_minor', 'closing_minor', 'other_movements_minor', 'cash_purchases_minor', 'savings_minor', 'savings_voids_minor', 'expected_to_bank_minor', 'unbanked_running_minor', 'daily_profit_minor', 'banking_flag', 'banking_difference_minor'] as const;
    expect((cashier.items ?? []).every((r) => hidden.every((k) => !(k in r)))).toBe(true);
    expect((cashier.items ?? []).every((r) => r.cash_expected_minor !== undefined)).toBe(true);
  });
});

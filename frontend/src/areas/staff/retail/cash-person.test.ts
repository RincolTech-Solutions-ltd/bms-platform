// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { allCashGroup, cashGroups, rowsIn } from './cash-state';
import { CASH_ORDER, CASH_PERSON_LEVELS, REPAYMENT_ORDER, cashLevelsFor, readChainOf, selectIn, writeChainOf } from './list-chain-state';
import { repaymentRows } from './advances';

// Issue #1277 (AppSheet parity gaps 6 and 8): the person level of the owner's bankings, withdrawals and savings, and every
// repayment grouped by the person who repaid. Fabricated ids, names and amounts.

beforeEach(() => localStorage.clear());

const shop = () => 'Test Branch A';
const U1 = '00000000-0000-4000-8000-0000000000a1';
const U2 = '00000000-0000-4000-8000-0000000000a2';
const bankings = [
  { id: 'b1', branch_id: 'br1', business_date: '2026-12-01', by: U1, by_name: 'Test Staff 01', amount_minor: 100000 },
  { id: 'b2', branch_id: 'br1', business_date: '2026-12-02', by: U2, by_name: 'Test Owner 01', amount_minor: 50000 },
  { id: 'b3', branch_id: 'br1', business_date: '2026-12-03', by: U1, by_name: 'Test Staff 01', amount_minor: 20000 },
  { id: 'b4', branch_id: 'br1', business_date: '2026-12-03', by: U1, by_name: 'Test Staff 01', amount_minor: 70000, voided: true },
];
const amount = { amount: (r: (typeof bankings)[number]) => r.amount_minor };

describe('the person level of the cash lists (issue #1277, FR-RET-31)', () => {
  it('is offered to the owner only, on bankings, withdrawals and savings, right after the shop', () => {
    expect(CASH_PERSON_LEVELS).toEqual(['branch', 'person', 'year', 'month', 'day']);
    for (const list of ['bankings', 'withdrawals', 'savings'] as const) {
      expect(cashLevelsFor(list, true, CASH_ORDER)).toEqual(CASH_PERSON_LEVELS);
      expect(cashLevelsFor(list, false, CASH_ORDER)).toEqual(CASH_ORDER);
    }
    // The usual order a new person starts with is unchanged: the person is a level the owner adds in Group by.
    expect(CASH_ORDER).toEqual(['branch', 'year', 'month', 'day']);
    expect(cashLevelsFor('advances', true, CASH_ORDER)).toEqual(CASH_ORDER);
    expect(cashLevelsFor('expenses', true, CASH_ORDER)).toEqual(CASH_ORDER);
  });

  it('groups by who entered each record, by name, with the total of the counted records and the voided apart', () => {
    const groups = cashGroups(bankings, 'person', {}, amount, shop);
    expect(groups.map((g) => [g.label, g.count, g.totalMinor, g.voided])).toEqual([
      ['Test Owner 01', 1, 50000, 0],
      ['Test Staff 01', 2, 120000, 1],
    ]);
    // Together they are the All row: nobody's records are left out or counted twice.
    expect(allCashGroup(bankings, {}, amount).totalMinor).toBe(170000);
  });

  it('carries the person opened down the chain', () => {
    const sel = selectIn({}, 'person', { key: U1 });
    expect(sel).toEqual({ personId: U1 });
    expect(rowsIn(bankings, sel).map((r) => r.id)).toEqual(['b1', 'b3', 'b4']);
    expect(cashGroups(bankings, 'day', sel, amount, shop).map((g) => [g.key, g.totalMinor])).toEqual([['2026-12-03', 20000], ['2026-12-01', 100000]]);
  });

  it('reads a record with no one recorded as Not recorded', () => {
    expect(cashGroups([{ id: 'x', business_date: '2026-12-01' }], 'person', {}, {}, shop)[0]?.label).toBe('Not recorded');
  });

  it("keeps the owner's order with the person, and gives anyone else the usual order for it", () => {
    writeChainOf('u1', 'bankings', ['branch', 'person', 'year', 'month', 'day']);
    expect(readChainOf('u1', 'bankings', CASH_ORDER, cashLevelsFor('bankings', true, CASH_ORDER))).toEqual(['branch', 'person', 'year', 'month', 'day']);
    expect(readChainOf('u1', 'bankings', CASH_ORDER, cashLevelsFor('bankings', false, CASH_ORDER))).toEqual([...CASH_ORDER]);
  });
});

describe('every repayment in one list (issue #1277, FR-RET-26)', () => {
  const listed = repaymentRows([
    { id: 'r1', advance_id: 'a1', advance_no: 'ADV-000001', party_id: 'p1', party_name: 'Test Owner 01', paid_on: '2026-11-20', amount_minor: 30000, by: U1, by_name: 'Test Staff 01' },
    { id: 'r2', advance_id: 'a2', advance_no: 'ADV-000002', party_id: 'p2', party_name: 'Test Staff 02', paid_on: '2026-12-05', amount_minor: 10000, by: U1, by_name: 'Test Staff 01' },
    { id: 'r3', advance_id: 'a1', advance_no: 'ADV-000001', party_id: 'p1', party_name: 'Test Owner 01', paid_on: '2026-12-06', amount_minor: 20000, by: U2, by_name: 'Test Owner 01' },
  ]);
  const figures = { amount: (r: (typeof listed)[number]) => r.amount_minor, person: (r: (typeof listed)[number]) => ({ id: r.party_id, name: r.party_name }) };

  it('opens by person, then year, then month', () => {
    expect(REPAYMENT_ORDER).toEqual(['person', 'year', 'month']);
  });

  it('dates each repayment by the day it was paid', () => {
    expect(listed.map((r) => r.business_date)).toEqual(['2026-11-20', '2026-12-05', '2026-12-06']);
  });

  it('groups by who repaid (not who entered it), with the total repaid at every level', () => {
    expect(cashGroups(listed, 'person', {}, figures, shop).map((g) => [g.label, g.count, g.totalMinor])).toEqual([
      ['Test Owner 01', 2, 50000],
      ['Test Staff 02', 1, 10000],
    ]);
    const owner = selectIn({}, 'person', { key: 'p1' });
    expect(cashGroups(listed, 'year', owner, figures, shop).map((g) => [g.key, g.totalMinor])).toEqual([['2026', 50000]]);
    const year = selectIn(owner, 'year', { key: '2026', from: '2026-01-01', to: '2026-12-31' });
    expect(cashGroups(listed, 'month', year, figures, shop).map((g) => [g.label, g.totalMinor])).toEqual([['December 2026', 20000], ['November 2026', 30000]]);
  });
});

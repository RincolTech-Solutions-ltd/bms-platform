import {
  retail,
  type Advance, type Banking, type CashSteps, type CashStepsQuery, type Expense, type Savings, type Withdrawal,
} from '../src/api/retail';
import { cashGroups, type CashFigures, type CashRowLike } from '../src/areas/staff/retail/cash-state';

// The layout pages' stand-in for the server's steps of a cash list (GET /api/v1/retail/reports/cash/steps) and for the records read at
// the last step: both answer from the records a page hands in, added up as src/api/retail-cashbook-mock.ts does, so nothing is fetched.

export interface CashRecordsIn {
  expenses?: Expense[];
  savings?: Savings[];
  bankings?: Banking[];
  withdrawals?: Withdrawal[];
  advances?: Advance[];
}

interface Read { branchIds?: string[]; from?: string; to?: string; categoryId?: string; itemId?: string; includeVoided?: boolean }

const within = <T extends { branch_id?: string; business_date?: string; voided?: boolean }>(rows: readonly T[], q: Read): T[] => rows.filter((r) =>
  (!q.branchIds || q.branchIds.includes(r.branch_id ?? ''))
  && (!q.from || (r.business_date ?? '') >= q.from)
  && (!q.to || (r.business_date ?? '') <= q.to)
  && (q.includeVoided !== false || !r.voided));

export function stubCashSteps(records: CashRecordsIn): void {
  const expenses = (q: Read) => within(records.expenses ?? [], q).filter((r) => (!q.categoryId || r.category_id === q.categoryId) && (!q.itemId || r.item_id === q.itemId));
  Object.assign(retail, {
    listExpenses: (q: Read) => Promise.resolve(expenses(q)),
    listSavings: (q: Read) => Promise.resolve(within(records.savings ?? [], q)),
    listBankings: (q: Read) => Promise.resolve(within(records.bankings ?? [], q)),
    listWithdrawals: (q: Read) => Promise.resolve(within(records.withdrawals ?? [], q)),
    listAdvances: (q: Read) => Promise.resolve(within(records.advances ?? [], q)),
    cashSteps: (q: CashStepsQuery): Promise<CashSteps> => {
      const read: Read = { branchIds: q.branchIds, from: q.from, to: q.to, categoryId: q.categoryId, itemId: q.itemId };
      const sel = { categoryId: q.categoryId, itemId: q.itemId, personId: q.personId };
      const amount = (r: { amount_minor?: number }) => r.amount_minor;
      const groups = q.list === 'expenses'
        ? cashGroups(expenses(read), q.level, sel, { amount, category: (r: Expense) => ({ id: r.category_id, name: r.category_name }), item: (r: Expense) => ({ id: r.item_id, name: r.item_name }) } as CashFigures<CashRowLike>, () => '')
        : q.list === 'advances'
          ? cashGroups(within(records.advances ?? [], read), q.level, sel, { amount: (r: Advance) => r.principal_minor, owed: (r: Advance) => r.balance_minor } as CashFigures<CashRowLike>, () => '')
          : cashGroups(within((q.list === 'savings' ? records.savings : q.list === 'bankings' ? records.bankings : records.withdrawals) ?? [], read), q.level, sel, { amount } as CashFigures<CashRowLike>, () => '');
      return Promise.resolve({
        list: q.list, level: q.level, currency: 'UGX',
        items: groups.map((g) => ({ key: g.key, label: q.level === 'branch' ? '' : g.label, from: g.from, to: g.to, count: g.count, voided_count: g.voided, imported_count: g.imported, total_minor: g.totalMinor, owed_minor: g.owedMinor })),
      } as CashSteps);
    },
  });
}

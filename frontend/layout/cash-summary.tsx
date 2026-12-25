import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import { businessToday, daysBefore, type CashDailyRow } from '../src/api/retail';
import { mockMe } from '../src/api/retail-mock';
import { ALL_BRANCHES } from '../src/auth/branch';
import { StaffContext } from '../src/areas/staff/context';
import { CashSummary } from '../src/areas/staff/retail/cash-summary';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page cash-summary.layout.test.ts lays out in a real browser (issue #1164): the Cash summary as the drill-down of the other
// reports, shop, year, month and day, each row with cash in, cash out, expected and the closing cash, across two shops and four
// days, with large amounts and a shortfall said in words. The report is in the query cache, so nothing is fetched. Every name and
// amount is invented.

const me = { ...mockMe('admin'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const [a, b] = (me.branches ?? []).flatMap((x) => (x.id ? [x.id] : []));
if (a === undefined || b === undefined) throw new Error('the mock admin needs two shops');
const today = businessToday();
const day = (branch_id: string, business_date: string, over: Partial<CashDailyRow> = {}): CashDailyRow => ({
  branch_id, business_date, ledger_basis: true, historical: false, cash_takings_minor: 987654300, cash_sale_voids_minor: 0, expense_voids_minor: 0,
  advance_voids_minor: 0, repayment_voids_minor: 0, banking_voids_minor: 0, withdrawal_voids_minor: 0, expenses_minor: 12345600, advances_out_minor: 0,
  repayments_in_minor: 0, withdrawals_in_minor: 0, banked_minor: 900000000, cash_expected_minor: 975308700, cash_purchases_minor: 1000000, savings_minor: 0,
  savings_voids_minor: 0, opening_minor: 0, closing_minor: 74308700, other_movements_minor: 0, expected_to_bank_minor: 974308700, banking_flag: 'shortfall',
  banking_difference_minor: -74308700, ...over,
});
const rows: CashDailyRow[] = [
  // A manual journal on the newest day, so the widest row also carries Other changes.
  day(a, today, { other_movements_minor: 45678900 }),
  day(a, daysBefore(today, 1), { banking_flag: 'ok', banking_difference_minor: 0 }),
  day(a, daysBefore(today, 3)),
  day(b, daysBefore(today, 2), { banking_flag: 'surplus', banked_minor: 990000000, banking_difference_minor: 15691300 }),
];
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
// It opens on today, one shop's day (issue #1511); the test then takes the last 7 days.
client.setQueryData(['retail', 'cash-daily', undefined, today, today], { currency: 'UGX', from: today, to: today, items: rows.slice(0, 1) });
client.setQueryData(['retail', 'cash-daily', undefined, daysBefore(today, 6), today], { currency: 'UGX', from: daysBefore(today, 6), to: today, items: rows });

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter('/staff/retail/cash-summary')}>
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch: ALL_BRANCHES }}>
        <div className="app-shell"><div className="app-content"><main className="rt">
          <CashSummary />
        </main></div></div>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);

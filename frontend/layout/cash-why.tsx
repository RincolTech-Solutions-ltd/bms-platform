import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import { businessToday, daysBefore, type CashDailyRow, type CashGapExplanation } from '../src/api/retail';
import { mockMe } from '../src/api/retail-mock';
import { StaffContext } from '../src/areas/staff/context';
import { DayCard } from '../src/areas/staff/retail/cash-summary';
import { CashWhyScreen } from '../src/areas/staff/retail/cash-why';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page cash-why.layout.test.ts lays out in a real browser (issue #1146): a day card of the Cash summary that looks wrong,
// with its one small Why? beside a long shop name, and the why page of that day with what looks wrong, the short sentence (arrived after the causes) and
// three likely causes with long words and large amounts. The answer is in the query cache, so nothing is fetched. With `?card`
// only the day card is drawn. Every name and amount is invented.

const me = { ...mockMe('admin'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const branch = me.branches?.[0]?.id ?? '';
const day = daysBefore(businessToday(), 1);
const card = new URLSearchParams(location.search).has('card');
// The why page reads its shop and day from the address, as it does when opened from a day.
history.replaceState(null, '', `${location.pathname}?${card ? 'card&' : ''}branch=${branch}&day=${day}`);

const row = {
  branch_id: branch, business_date: day, ledger_basis: true, opening_minor: -987654321, cash_takings_minor: 0, closing_minor: -987654321,
  cash_expected_minor: -987654321, checks: ['opening_below_zero', 'unbanked_growing'],
} as CashDailyRow;
const answer: CashGapExplanation = {
  branch_id: branch, business_date: day, currency: 'UGX',
  signals: [{ code: 'opening_below_zero', amount_minor: -987654321, since: daysBefore(day, 4) }, { code: 'unbanked_growing', amount_minor: 123456789, days: 21 }],
  causes: [
    { code: 'cash_expense_on_small_day', signal: 'opening_below_zero', business_date: daysBefore(day, 4), amount_minor: 987654321, record_kind: 'expense', record_id: 'e0000000-0000-4000-8000-000000000001', words: 'An expense of UGX 987,654,321 (Test rent, salaries and the security company for the back store) is saved as paid from shop cash, but the shop took no cash that day. If savings or the bank paid it, change Paid from.' },
    { code: 'cash_restock_on_small_day', signal: 'opening_below_zero', business_date: daysBefore(day, 3), amount_minor: 45000000, record_kind: 'restock', record_id: 'p0000000-0000-4000-8000-000000000001', words: 'Stock of UGX 45,000,000 bought on a test day (PUR-000123) is saved as paid in cash, but the shop took only UGX 5,000 in cash that day. If the bank paid it, correct the purchase.' },
    { code: 'banking_not_recorded', signal: 'unbanked_growing', business_date: day, amount_minor: 123456789, record_kind: 'banking', words: 'Nothing banked since a test day, 21 days ago. UGX 123,456,789 is waiting to be banked. If it was banked, record the banking.' },
  ],
} as CashGapExplanation;
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
client.setQueryData(['retail', 'cash-why', branch, day], answer);
// The optional sentence, asked after the causes, as if it had arrived.
client.setQueryData(['retail', 'cash-why-sentence', branch, day], { sentence: 'The UGX 987,654,321 for test rent and salaries was likely paid from savings but saved as shop cash.' });

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter('/staff/retail/cash-summary/why')}>
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch }}>
        <div className="app-shell"><div className="app-content"><main>
          {card ? <ul style={{ listStyle: 'none', padding: 0 }}><DayCard row={row} shop="Test Trading Co, the long main street shop by the market" /></ul> : <CashWhyScreen />}
        </main></div></div>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);

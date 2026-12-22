import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import { lending } from '../src/api/lending';
import { lendingMomoAnswer } from '../src/api/lending-momo-mock';
import { mockMe } from '../src/api/retail-mock';
import { StaffContext } from '../src/areas/staff/context';
import { LENDING_MOMO_MATCH, LendingMomoMatchScreen } from '../src/areas/staff/lending/momo-match';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page lending-momo.layout.test.ts lays out in a real browser (issue #1360): a lender's Check mobile money with the longest
// words a statement can bring: a sender's and a member's name of one long word, a long receipt number and a large amount, in every
// group. ?font= scales the root font size as a phone's large text setting does. Every name, number and figure is invented.

const query = new URLSearchParams(window.location.search);
document.documentElement.style.fontSize = `${16 * Number(query.get('font') ?? '1')}px`;

const LONG = 'TESTBORROWERWITHONEVERYLONGNAMEANDNOSPACESINITATALL';
const answer = lendingMomoAnswer();
const long = <T extends { ref?: string; member_name?: string; amount_minor?: number }>(r: T): T => ({ ...r, ref: 'RC-TESTBRANCH-000000001360', member_name: LONG, amount_minor: 123_450_000 });
lending.momoMatch = async () => ({
  ...answer,
  lines: (answer.lines ?? []).map((l) => ({ ...l, amount_minor: 123_450_000, sender_name: LONG, sender_phone: '********0101', possible_duplicate: true, record: l.record && long(l.record) })),
  not_on_statement: (answer.not_on_statement ?? []).map(long),
});

const me = {
  ...mockMe('sales'), modules: ['lending'], permission_scopes: undefined,
  permissions: ['lending.loans.read', 'lending.savings.read', 'lending.repayments.reverse_request', 'lending.savings.withdraw'],
  tours: { 'tours-off': { status: 'dismissed', version: 1 } },
} as unknown as Me;
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter(LENDING_MOMO_MATCH)}>
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? null }}>
        <div className="app-shell"><div className="app-content"><LendingMomoMatchScreen /></div></div>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);

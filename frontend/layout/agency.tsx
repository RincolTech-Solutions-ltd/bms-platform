import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { AgencyCount, AgencyDay } from '../src/api/agency';
import type { Me } from '../src/api/client';
import { businessToday } from '../src/api/retail';
import { mockMe } from '../src/api/retail-mock';
import { StaffContext } from '../src/areas/staff/context';
import { AgencyDayPage } from '../src/areas/staff/agency/days';
import { LINES_KEY } from '../src/areas/staff/agency/state';
import { AgencyToday } from '../src/areas/staff/agency/today';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page agency.layout.test.ts lays out in a real browser (issue #1878): agent banking Today during the day (?page=today) and one
// day with both counts (?page=day), two lines with long names and large amounts. ?font= scales the root font size. Everything is in
// the query cache, so nothing is fetched. Every name and amount is invented.

const query = new URLSearchParams(window.location.search);
document.documentElement.style.fontSize = `${16 * Number(query.get('font') ?? '1')}px`;

const base = mockMe('owner') as Me;
const me = { ...base, permissions: [...(base.permissions ?? []), 'core.agency.count', 'core.agency.read_all'], tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const branch = me.branches?.[0]?.id ?? 'b1';
const today = businessToday();
const lines = [
  { id: 'l1', name: 'Test Bank With A Long Name', active: true },
  { id: 'l2', name: 'Test Mobile Money Network', active: true },
];
const count = (cash: number, a: number, b: number, at: string): AgencyCount => ({
  revision: 1, cash_minor: cash, floats: [{ line_id: 'l1', name: lines[0]!.name, amount_minor: a }, { line_id: 'l2', name: lines[1]!.name, amount_minor: b }],
  total_minor: cash + a + b, counted_by_name: 'Test Counter 01', counted_at: at, earlier: [],
});
const morning = count(123456700, 98765400, 45678900, `${today}T05:00:00Z`);
const evening = count(120000000, 90000000, 40000000, `${today}T16:00:00Z`);
const day = (over: Partial<AgencyDay>): AgencyDay => ({
  day_id: 'd1', branch_id: branch, business_date: today, currency: 'UGX', state: 'open', lines, movements: [
    { id: 'm1', direction: 'in', amount_minor: 50000000, purpose: 'from_bank', note: 'Test note', made_by_name: 'Test Counter 01', made_at: `${today}T09:00:00Z` },
  ],
  morning, sums: { start_minor: morning.total_minor, put_in_minor: 50000000, taken_out_minor: 0, expected_minor: morning.total_minor + 50000000 },
  may_correct_morning: true, may_correct_evening: true, ...over,
});

const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
client.setQueryData(LINES_KEY, lines);
client.setQueryData(['agency', 'day', branch, 'today'], day({}));
client.setQueryData(['agency', 'day-page', 'd1'], day({
  state: 'closed', evening,
  sums: { start_minor: morning.total_minor, put_in_minor: 50000000, taken_out_minor: 0, expected_minor: morning.total_minor + 50000000, counted_minor: evening.total_minor, difference_minor: evening.total_minor - morning.total_minor - 50000000, result: 'short' },
}));

const page = query.get('page') === 'day' ? <AgencyDayPage dayId="d1" /> : <AgencyToday />;

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter('/staff/agency')}>
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch }}>
        <div className="app-shell"><div className="app-content">{page}</div></div>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { JSX } from 'react';
import type { AgencyCount, AgencyDay, AgencyDayList } from '../src/api/agency';
import type { Me } from '../src/api/client';
import { businessToday, daysBefore } from '../src/api/retail';
import { mockMe } from '../src/api/retail-mock';
import { PageTitle } from '../src/app/ui/PageFrame';
import { StaffContext } from '../src/areas/staff/context';
import { AgencyDayPage, AgencyDays } from '../src/areas/staff/agency/days';
import { AgencyLines, LinesEditor } from '../src/areas/staff/agency/lines';
import { AGENCY_NAME, LINES_KEY, monthOf } from '../src/areas/staff/agency/state';
import { AgencyToday } from '../src/areas/staff/agency/today';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page agency.layout.test.ts lays out in a real browser (issue #1878): agent banking Today during the day (?page=today) and after
// the evening (?page=closed), one day with both counts (?page=day), the days of the month (?page=days), the banks and networks
// (?page=lines) and the first page after one bank was added (?page=first); long names and large amounts. ?font= scales the root font
// size, ?theme=dark draws the dark theme. Everything is in the query cache, so nothing is fetched. Every name and amount is invented.

const query = new URLSearchParams(window.location.search);
document.documentElement.style.fontSize = `${16 * Number(query.get('font') ?? '1')}px`;
if (query.get('theme') === 'dark') document.documentElement.dataset.theme = 'dark';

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

const closed = day({
  state: 'closed', evening,
  sums: { start_minor: morning.total_minor, put_in_minor: 50000000, taken_out_minor: 0, expected_minor: morning.total_minor + 50000000, counted_minor: evening.total_minor, difference_minor: evening.total_minor - morning.total_minor - 50000000, result: 'short' },
});
const name = query.get('page') ?? 'today';
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
client.setQueryData(LINES_KEY, name === 'first' ? [lines[0]] : lines);
client.setQueryData(['agency', 'day', branch, 'today'], name === 'closed' ? closed : day({}));
client.setQueryData(['agency', 'day-page', 'd1'], closed);
client.setQueryData(['agency', 'days', monthOf(today), branch], {
  currency: 'UGX',
  covers: { branch: 'Test Shop One' },
  totals: { short_minor: 98765400, over_minor: 12345600, commission_minor: 45678900, not_closed: 1 },
  items: Array.from({ length: 6 }, (_, i) => ({
    day_id: `d${i + 1}`, branch_id: branch, branch_name: 'Test Shop One', business_date: daysBefore(today, i), state: i === 1 ? ('open' as const) : ('closed' as const),
    difference_minor: i % 2 ? -98765400 : 0, result: i % 2 ? ('short' as const) : ('correct' as const), closed_by_name: i === 1 ? null : 'Test Counter With A Long Name 01',
  })),
} satisfies AgencyDayList);

// The first page after one bank was added (issue #1878 review): as Today draws it until Start counting.
const first = (
  <main>
    <PageTitle title={AGENCY_NAME} />
    <LinesEditor first />
  </main>
);
const pages: Record<string, JSX.Element> = { day: <AgencyDayPage dayId="d1" />, days: <AgencyDays />, lines: <AgencyLines />, first };
const page = pages[name] ?? <AgencyToday />;

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter('/staff/agency')}>
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch }}>
        <div className="app-shell"><div className="app-content">{page}</div></div>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);

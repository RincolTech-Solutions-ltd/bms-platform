import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { LoanWatch } from '../src/api/lending';
import { LoanWatchCard, loanWatchKey } from '../src/areas/staff/lending/loan-watch-card';
import '../src/app/theme.css';
import '../src/app/ui/index.css';

// The page loan-watch.layout.test.ts lays out in a real browser (issue #1371): Loans to watch with the week's note at its longest,
// three lines of 400 characters, the most the check keeps (WatchWriter.MAX_LINE). ?font= scales the root font size. Every name and
// figure is invented.

const font = Number(new URLSearchParams(window.location.search).get('font') ?? '1');
document.documentElement.style.fontSize = `${font * 100}%`;

const line =
  'Test Officer 01 collected UGX 38,805,600 of UGX 42,180,000 due in the last 4 weeks, which is 92%, while the business as a whole collected 65%. ' +
  'In the same 4 weeks, 5 loans fell behind, 1 was written off (UGX 6,300,000) and 3 were rescheduled. ' +
  '2 loans given out in the last 6 months are already over 30 days late, with UGX 7,800,000 owed. ';
const longest = line.padEnd(400, 'They are the loans to ask about first this week. ');

const watch: LoanWatch = {
  as_of: '2026-12-22',
  currency: 'UGX',
  findings: [
    { kind: 'officer_facts', check: 'officer', severity: 'high', sentence: line.trim(), at_risk_minor: 11_174_400, count: 7, link_kind: 'insights' },
  ],
  more: 0,
  note: {
    week_of: '2026-12-21',
    generated_at: '2026-12-21T04:05:00Z',
    lines: [1, 2, 3].map(() => ({ text: longest, link_kind: 'insights' })),
  },
};

const client = new QueryClient();
client.setQueryData(loanWatchKey(undefined), watch);
const router = createRouter({
  routeTree: createRootRoute({
    component: () => (
      <main className="rt">
        <section className="home-cards" aria-label="Your business today">
          <LoanWatchCard />
        </section>
      </main>
    ),
  }),
  history: createMemoryHistory({ initialEntries: ['/'] }),
});

createRoot(document.getElementById('root') as HTMLElement).render(
  <QueryClientProvider client={client}>
    <RouterProvider router={router as never} />
  </QueryClientProvider>,
);

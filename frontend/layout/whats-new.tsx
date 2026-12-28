import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import { businessToday, daysBefore } from '../src/api/business-day';
import { mockMe } from '../src/api/retail-mock';
import { PageTitle } from '../src/app/ui/PageFrame';
import { Card, ListRow, RowList } from '../src/app/ui/ListRow';
import { StaffContext } from '../src/areas/staff/context';
import { StaffBar } from '../src/areas/staff/route';
import { StaffTabBar } from '../src/areas/staff/tabs';
import { WhatsNewPage } from '../src/areas/staff/whats-new';
import { TourProvider } from '../src/tour/host';
import type { NewEntry } from '../src/whats-new/entries';
import { WhatsNewLine } from '../src/whats-new/WhatsNewLine';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page whats-new.layout.test.ts lays out in a real browser (issue #1623): the line on Home (?page=line) and the list
// (?page=list), as the staff layout draws them. ?theme=dark draws the dark theme; ?font= scales the root font size. The changes are
// invented, two of them as long as they may be, and their days follow today, so the page never runs out of news.

const query = new URLSearchParams(window.location.search);
document.documentElement.style.fontSize = `${16 * Number(query.get('font') ?? '1')}px`;
try { localStorage.clear(); localStorage.setItem('bms.theme', query.get('theme') ?? 'light'); } catch { /* a blocked storage shows no line, and the test says so */ }

const me = { ...mockMe('admin'), modules: ['retail'], tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const back = (days: number) => daysBefore(businessToday(), days);
const news = (days: number, text: string, to?: string): NewEntry => ({ id: `${back(days)}-${text.length}`, date: back(days), text, everyone: true, to });
const ENTRIES = [
  news(0, 'Set test prices for each unit of an item, when you add it and also when you buy more of it.', '/staff/retail/quick-add'),
  news(1, 'See each test item sold, how many and for how much.', '/staff/retail/sales'),
  news(2, 'Text on the screen is larger.'),
  news(9, 'Take a test payment from a customer who owes, without looking for the sale it is for first.', '/staff/retail/credit-sales'),
];
const branch = me.branches?.[0]?.id ?? '';
const ignore = () => undefined;
const list = query.get('page') === 'list';

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter(list ? '/staff/whats-new' : '/staff')}>
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })}>
      <StaffContext.Provider value={{ me, branch }}>
        <TourProvider me={me} saveProgress={false}>
          <div className="app-shell"><div className="app-content"><div className="nav-layout">
            <div className="nav-layout-main">
              <StaffBar me={me} branch={branch} onBranch={ignore} onSignOut={ignore} onSignOutEverywhere={ignore} onMyDetails={ignore} />
              {list ? <WhatsNewPage entries={ENTRIES} /> : (
                <main>
                  <PageTitle title="Home" />
                  <WhatsNewLine me={me} entries={ENTRIES} />
                  <Card title="Today"><RowList label="Today"><ListRow title="Test row" to="/staff/more" /></RowList></Card>
                </main>
              )}
            </div>
            <StaffTabBar me={me} />
          </div></div></div>
        </TourProvider>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import { mockMe } from '../src/api/retail-mock';
import { PageTitle } from '../src/app/ui/PageFrame';
import { Card } from '../src/app/ui/ListRow';
import { StaffContext } from '../src/areas/staff/context';
import { PushToggle } from '../src/areas/staff/notifications/page';
import { StaffBar } from '../src/areas/staff/route';
import { PushFailed, type PushState, type createPush } from '../src/push/push';
import { TurnOnCard } from '../src/push/TurnOnCard';
import { TourProvider } from '../src/tour/host';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page turn-on-card.layout.test.ts lays out in a real browser (issue #1779): the card above Home, or with ?page=1 the switch of the
// Notifications page. A tap ends as ?end= says: on, blocked, failed or busy. ?theme=dark draws the dark theme. The device is a fake.

const query = new URLSearchParams(window.location.search);
const end = query.get('end') ?? 'on';
try { localStorage.clear(); localStorage.setItem('bms.theme', query.get('theme') ?? 'light'); } catch { /* a blocked storage draws the light theme */ }

let state: PushState = 'off';
const push = {
  state: () => Promise.resolve(state),
  enable: () => {
    if (end === 'busy') return new Promise<PushState>(() => undefined);
    if (end === 'failed') return Promise.reject(new PushFailed('no_answer'));
    state = end as PushState;
    return Promise.resolve(state);
  },
} as unknown as ReturnType<typeof createPush>;

const me = { ...mockMe('admin'), modules: ['retail'], tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const branch = me.branches?.[0]?.id ?? '';
const ignore = () => undefined;
const page = query.has('page');

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter(page ? '/staff/notifications' : '/staff')}>
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch }}>
        <TourProvider me={me} saveProgress={false}>
          <div className="app-shell"><div className="app-content"><div className="nav-layout">
            <div className="nav-layout-main">
              <StaffBar me={me} branch={branch} onBranch={ignore} onSignOut={ignore} onSignOutEverywhere={ignore} onMyDetails={ignore} />
              {!page && <TurnOnCard push={push} />}
              {page ? (
                <main className="rt ln settings-page">
                  <PageTitle title="Notifications" />
                  <section className="rt-card stack"><PushToggle push={push} /></section>
                </main>
              ) : (
                <main><PageTitle title="Home" /><Card title="Today"><p>Test words</p></Card></main>
              )}
            </div>
          </div></div></div>
        </TourProvider>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);

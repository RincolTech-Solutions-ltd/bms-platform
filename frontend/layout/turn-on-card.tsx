import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { useState } from 'react';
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
// Notifications page. A tap ends as ?end= says: on, blocked, failed, refused (then the device cannot be checked) or busy; end=unsure cannot be checked from the start, and end=stopped was signed out everywhere. ?theme=dark draws the dark theme. The device is a fake.

const query = new URLSearchParams(window.location.search);
const end = query.get('end') ?? 'on';
try { localStorage.clear(); if (end === 'stopped') localStorage.setItem('bms.push.ask', JSON.stringify({ notNow: 0, at: 0, done: true })); localStorage.setItem('bms.theme', query.get('theme') ?? 'light'); } catch { /* a blocked storage draws the light theme */ }

let state: PushState = end === 'stopped' ? 'stopped' : 'off';
let unsure = end === 'unsure';
const push = {
  state: () => late ? new Promise<PushState>((done) => { (window as unknown as { answer: () => void }).answer = () => done(state); }) : (unsure ? Promise.reject(new PushFailed('refused')) : Promise.resolve(state)),
  allowed: () => state === 'stopped' || state === 'on',
  disable: () => {
    unsure = false;
    return Promise.resolve((state = 'off'));
  },
  enable: () => {
    if (end === 'busy') return new Promise<PushState>(() => undefined);
    if (end === 'failed') return Promise.reject(new PushFailed('no_answer'));
    if (end === 'refused') {
      unsure = true;
      return Promise.reject(new PushFailed('refused'));
    }
    state = end === 'stopped' ? 'on' : (end as PushState);
    return Promise.resolve(state);
  },
} as unknown as ReturnType<typeof createPush>;

const me = { ...mockMe('admin'), modules: ['retail'], tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const branch = me.branches?.[0]?.id ?? '';
const ignore = () => undefined;
const page = query.has('page');
const late = query.has('late');

/** ?late=1 is a work page, open before the device's answer (window.answer) comes; Next page opens another one. */
function Walk() {
  const [at, setAt] = useState(late ? '/staff/approvals' : '/staff');
  return (
    <>
      <TurnOnCard push={push} page={at} />
      {late && <main><Card title="Test request"><button type="button" className="btn-primary">Approve</button> <button type="button" onClick={() => setAt('/staff/money')}>Next page</button></Card></main>}
    </>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter(page ? '/staff/notifications' : '/staff')}>
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch }}>
        <TourProvider me={me} saveProgress={false}>
          <div className="app-shell"><div className="app-content"><div className="nav-layout">
            <div className="nav-layout-main">
              <StaffBar me={me} branch={branch} onBranch={ignore} onSignOut={ignore} onSignOutEverywhere={ignore} onMyDetails={ignore} />
              {!page && <Walk />}
              {late ? null : page ? (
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

import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { api, fetchMe, type Me } from '../src/api/client';
import { useSessionRestore } from '../src/areas/staff/route';
import { OfflineBanner } from '../src/areas/staff/top-bar';
import { getAccessToken, subscribe } from '../src/auth/session';
import { BrandLoader } from '../src/components/states';
import { browserServices, OfflineProvider, useOfflineSupport } from '../src/offline/offline-context';
import '../src/app/theme.css';
import '../src/app/ui/index.css';

// The page offline-start.layout.test.ts opens in a real browser (issue #1032): a cold start after one earlier online
// visit, with the network then either offline or a black hole (navigator.onLine true, every request left
// unanswered). The real useSessionRestore (areas/staff/route.tsx), useOfflineSupport and OfflineBanner run exactly as
// the staff shell does; a bare Sell heading and a plain Sales list stand in for the real screens, enough to prove the
// app opens on the saved profile and the saved reads within seconds, and shows the offline banner. Every id is
// invented (api/retail-mock.ts). window.wentToSignIn marks a wrong fallback to sign-in, which the test asserts never happens.

const BRANCH_A = '00000000-0000-4000-8000-0000000000a1';

const client = new QueryClient({ defaultOptions: { queries: { retry: 1 }, mutations: { networkMode: 'always' } } });

function Screens({ me, signedIn }: { me: Me; signedIn: boolean }) {
  const offline = useOfflineSupport(me, signedIn, browserServices, client);
  const sales = useQuery({
    queryKey: ['retail', 'sales', { branch_id: BRANCH_A }],
    queryFn: async () => {
      const { data, error } = await api.GET('/api/v1/retail/sales', { params: { query: { branch_id: [BRANCH_A] } } });
      if (error || !data) throw new Error('Could not load the sales');
      return data;
    },
  });
  const items = offline?.catalogue ? Object.values(offline.catalogue.products).flat() : [];
  return (
    <OfflineProvider value={offline}>
      <OfflineBanner me={me} />
      <h1 data-testid="sell-screen">{`Sell (${items.length} items on this phone)`}</h1>
      <h2 data-testid="sales-list">Sales</h2>
      <ul>{(sales.data?.items ?? []).map((s) => <li key={s.id}>{s.receipt_number ?? s.id}</li>)}</ul>
    </OfflineProvider>
  );
}

function App() {
  const token = useSyncExternalStore(subscribe, getAccessToken);
  const me = useQuery({ queryKey: ['me', token], queryFn: () => fetchMe(), enabled: token !== null });
  const { restoring, offlineMe, label } = useSessionRestore(token, false, async () => {
    (window as unknown as { wentToSignIn?: boolean }).wentToSignIn = true;
  });
  const profile = me.data ?? offlineMe ?? undefined;
  if (restoring || !profile) return <BrandLoader label={restoring ? label : 'Loading'} />;
  return <Screens me={profile} signedIn={me.data !== undefined} />;
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <QueryClientProvider client={client}>
    <App />
  </QueryClientProvider>,
);

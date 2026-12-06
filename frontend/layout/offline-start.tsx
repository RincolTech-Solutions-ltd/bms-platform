import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { api, fetchMe, type Me } from '../src/api/client';
import { storedOrDefaultBranch, useActiveBranch } from '../src/areas/staff/branch-picker';
import { StaffContext } from '../src/areas/staff/context';
import { usePatientFallbackProfile, usePatientLabel, useSessionRestore } from '../src/areas/staff/route';
import { RecordSale } from '../src/areas/staff/retail/sale';
import { OfflineBanner } from '../src/areas/staff/top-bar';
import { getAccessToken, refreshFailedOffline, subscribe } from '../src/auth/session';
import { BrandLoader } from '../src/components/states';
import { browserServices, OfflineProvider, useOfflineSupport } from '../src/offline/offline-context';
import { layoutRouter } from './router';
import '../src/app/theme.css';
import '../src/app/ui/index.css';

// The page offline-start.layout.test.ts opens in a real browser (issue #1032): a cold start after one earlier online
// visit, with the network then either offline or a black hole (navigator.onLine true, every request left
// unanswered). The real useSessionRestore, usePatientLabel, usePatientFallbackProfile (areas/staff/route.tsx),
// useActiveBranch (branch-picker.tsx), useOfflineSupport and OfflineBanner run exactly as the staff shell does,
// blocking the screen and then going on past the patient backstop the same way. The real Sell screen (`RecordSale`,
// retail/sale.tsx) proves the saved catalogue the first online visit wrote to this device (ADR-067) lets a cash sale
// be built and kept on the phone from a cold start (brief item 3); a plain list stands in for All sales, which never
// shows an unsynced outbox sale anyway (it only ever reads confirmed sales), enough to prove the saved reads of
// NFR-OFF-07/09 show within seconds. `opening` (layout-choice.ts, useMainEntry) is left out: it only ever starts
// true from openMainAddress() or the installed app's own start-up (startedFromApp(), gated on pathname === '/staff'),
// neither of which this fixture's own address triggers, so it is always false here too, exactly as the real shell's
// gate also leaves it; `route.dom.test.tsx` proves that path instead, with a real router. Every id is invented
// (api/retail-mock.ts). window.wentToSignIn marks a wrong fallback to sign-in, which the test asserts never happens.

const BRANCH_A = '00000000-0000-4000-8000-0000000000a1';

const client = new QueryClient({ defaultOptions: { queries: { retry: 1 }, mutations: { networkMode: 'always' } } });
const router = layoutRouter('/staff/retail/sale');

// The geolocation-consent prompt a cold start on the real Sell screen would otherwise also show (entry-location.tsx)
// is not what this fixture tests, so it is answered up front, the same way a returning person's device already has.
try {
  window.localStorage.setItem('bms.entry-location', 'no');
} catch {
  // Private windows may refuse storage; the prompt would show once, not fail the fixture.
}

function Screens({ me, branch, signedIn }: { me: Me; branch: string | null; signedIn: boolean }) {
  const offline = useOfflineSupport(me, signedIn, browserServices, client);
  const sales = useQuery({
    queryKey: ['retail', 'sales', { branch_id: BRANCH_A }],
    queryFn: async () => {
      const { data, error } = await api.GET('/api/v1/retail/sales', { params: { query: { branch_id: [BRANCH_A] } } });
      if (error || !data) throw new Error('Could not load the sales');
      return data;
    },
  });
  return (
    <OfflineProvider value={offline}>
      <OfflineBanner me={me} />
      <div data-testid="sell-screen">
        <RouterContextProvider router={router}>
          <StaffContext.Provider value={{ me, branch: branch ?? BRANCH_A }}>
            <RecordSale />
          </StaffContext.Provider>
        </RouterContextProvider>
      </div>
      <h2 data-testid="sales-list">Sales</h2>
      <ul>{(sales.data?.items ?? []).map((s) => <li key={s.id}>{s.sale_no ?? s.id}</li>)}</ul>
    </OfflineProvider>
  );
}

function App() {
  const token = useSyncExternalStore(subscribe, getAccessToken);
  const me = useQuery({ queryKey: ['me', token], queryFn: () => fetchMe(), enabled: token !== null });
  const { restoring, offlineMe } = useSessionRestore(token, false, async () => {
    (window as unknown as { wentToSignIn?: boolean }).wentToSignIn = true;
  });
  const profileBase = me.data ?? offlineMe ?? undefined;
  const active = useActiveBranch(profileBase, refreshFailedOffline());
  const { label, patient } = usePatientLabel(restoring || !profileBase || !active.ready);
  const patientProfile = usePatientFallbackProfile(patient, profileBase !== undefined);
  const profile = profileBase ?? patientProfile ?? undefined;
  const branch = active.branch ?? (patient && profile ? storedOrDefaultBranch(profile) : null);
  const ready = active.ready || (patient && profile !== undefined);
  if ((restoring || !profile || !ready) && !(patient && profile !== undefined)) return <BrandLoader label={label} />;
  return <Screens me={profile} branch={branch} signedIn={me.data !== undefined} />;
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <QueryClientProvider client={client}>
    <App />
  </QueryClientProvider>,
);

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { AutoUpdateLayer, setWorkerRegistration, startAutoUpdate, workerTookOver } from './app/auto-update';
import { startWithoutWorker } from './app/without-worker';
import { router } from './app/router';
import { followApprovalAsks } from './api/client';
import { DoneToast, doneToasts } from './areas/staff/retail/toast';
import { startSweepingCustomers } from './areas/staff/retail/unanswered-customers';
import { refusedForReason } from './areas/staff/retail/change-reasons';
import { isLeaving } from './app/ui/still-here';
import { followPages, followSaves } from './app/page-work';
import { startOfflineSaving } from './offline/ready';
import { keepEveningLink } from './auth/evening-link';
import { onPersonLeft, refreshing } from './auth/session';
import { figuresOf, followItemFigures } from './offline/item-figures';
import { liftCover } from './app/update-cover';
import { readAgainOnceSignedIn } from './app/sign-in-back';
import { onceStyled } from './app/once-styled';
import './app/theme.css';
import './app/ui/index.css';

// A change is never held back to be sent later when the app is offline (NFR-OFF-04): it is sent at once and fails plainly. Reads
// pause offline and show the figures kept on the phone (issue #763, ADR-116).
// ADR-148: a change refused for want of a reason means the Owner turned reasons on since /me was read; it is read again.
const queryClient: QueryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1 }, mutations: { networkMode: 'always' } },
  mutationCache: doneToasts((error) => {
    if (refusedForReason(error)) void queryClient.invalidateQueries({ queryKey: ['me'] });
  }, () => isLeaving(router)),
});

// A save that went through ends the hold of what was typed for it (#1519).
followSaves(queryClient.getMutationCache());

// A first request sent for approval brings My requests into the menu at once (#1877).
followApprovalAsks(queryClient);

// So does another address, at once.
followPages(router.history);

// Nothing read for one person is ever shown to the next one at a shared phone (session.ts).
onPersonLeft(() => {
  queryClient.clear();
  figuresOf(queryClient)?.forget();
});

// The items a save changed show their new figures at once, on every list (issue #1603, ADR-240).
followItemFigures(queryClient);

// What failed while the sign-in could not be checked is read again once it is good (issue #1816).
readAgainOnceSignedIn(queryClient);

// A new worker that has taken over replaces the old app at a safe moment, never by an immediate reload (#576, ADR-088): the
// plugin's own answer to a new worker is location.reload(), which could land in the middle of a sale.
registerSW({
  immediate: true,
  onNeedReload: () => void workerTookOver(),
  onRegisteredSW: (_url, registration) => setWorkerRegistration(registration),
});
// Chrome on an iPhone has no service worker: there the server is asked for its build, and a plain reload gets the new one (#1425).
startWithoutWorker();
startAutoUpdate(refreshing);
// The app saves itself on the phone for a start with the data off, and asks to keep that storage once installed (#1053, ADR-150).
const quiet = () => router.state.status === 'idle' && queryClient.isFetching() === 0;
startOfflineSaving(quiet);

// The names and phones of customers whose add got no answer go from the phone after a day (issue #1756).
startSweepingCustomers();

// An evening message's link (issue #1307, ADR-204): its token is kept for this tab and taken out of the address.
keepEveningLink();

const root = document.getElementById('root');
if (!root) throw new Error('missing #root');

onceStyled(() => {
  // Loaded again for a new version: the cover stays until this screen has its figures (#1519).
  liftCover(quiet);
  createRoot(root).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
        <AutoUpdateLayer />
        <DoneToast />
      </QueryClientProvider>
    </StrictMode>,
  );
});

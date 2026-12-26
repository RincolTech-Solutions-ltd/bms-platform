import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { AutoUpdateLayer, reportPreloadError, setWorkerRegistration, startAutoUpdate, workerTookOver } from './app/auto-update';
import { startWithoutWorker } from './app/without-worker';
import { router } from './app/router';
import { DoneToast, doneToasts } from './areas/staff/retail/toast';
import { refusedForReason } from './areas/staff/retail/change-reasons';
import { isLeaving } from './app/ui/still-here';
import { followPages, pageSaved } from './app/page-work';
import { reloadOnce } from './app/stale-app';
import { hasUnsavedWork } from './app/unsaved-work';
import { startOfflineSaving } from './offline/ready';
import { keepEveningLink } from './auth/evening-link';
import { onPersonLeft, refreshing } from './auth/session';
import { figuresOf, followItemFigures } from './offline/item-figures';
import { liftCover } from './app/update-cover';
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
queryClient.getMutationCache().subscribe((event) => {
  if (event.type === 'updated' && event.action.type === 'success') pageSaved();
});

// So does another address, at once.
followPages(router.history);

// Nothing read for one person is ever shown to the next one at a shared phone (session.ts).
onPersonLeft(() => {
  queryClient.clear();
  figuresOf(queryClient)?.forget();
});

// The items a save changed show their new figures at once, on every list (issue #1603, ADR-240).
followItemFigures(queryClient);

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
startOfflineSaving();

// Loaded again for a new version: the cover stays until this screen has its figures (#1519).
liftCover(() => router.state.status === 'idle' && queryClient.isFetching() === 0);

// Vite reports a screen file it could not preload (a deploy replaced it). With nothing unsaved, load the new app once, as
// before. With a cart or a form in progress, never reload by itself (#1031): show the plain notice instead, and leave the
// error itself alone, since preventing it here would resolve the broken import to undefined instead of rejecting it, which
// the router's own RouteError (stale-app.tsx) could no longer recognise as a stale screen. RouteError calls reportPreloadError
// itself when that happens during an open screen, so the notice shows either way.
window.addEventListener('vite:preloadError', (event) => {
  if (hasUnsavedWork()) {
    reportPreloadError();
    return;
  }
  if (reloadOnce()) event.preventDefault();
});

// An evening message's link (issue #1307, ADR-204): its token is kept for this tab and taken out of the address.
keepEveningLink();

const root = document.getElementById('root');
if (!root) throw new Error('missing #root');

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
      <AutoUpdateLayer />
      <DoneToast />
    </QueryClientProvider>
  </StrictMode>,
);

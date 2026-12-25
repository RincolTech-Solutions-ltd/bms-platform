import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { InstallWay } from '../src/install/browser';
import { InstallPageView } from '../src/install/InstallPage';
import { INSTALLED_KEY } from '../src/install/install';
import { keptKey } from '../src/areas/staff/lending/kept-form';
import { StaffContext, type StaffContextValue } from '../src/areas/staff/context';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page install-page.layout.test.ts lays out in a real browser (issue #1520): the install page as each browser shows it (`?way=`),
// `&kept` with an unfinished form left in this browser, `?done` (set before the page loads, see the test) after an install. `&font=`
// scales the root font size as a phone's large text setting does, `&theme=dark` the dark theme.

const query = new URLSearchParams(window.location.search);
document.documentElement.style.fontSize = `${16 * Number(query.get('font') ?? '1')}px`;
if (query.get('theme')) document.documentElement.dataset.theme = query.get('theme') as string;
const kept = keptKey(window.location.host, 'u1', 'member');
if (query.has('kept')) localStorage.setItem(kept, JSON.stringify({ at: Date.now(), draft: {} }));
else localStorage.removeItem(kept);
if (!query.has('done')) localStorage.removeItem(INSTALLED_KEY);
const staff = { me: { user_id: 'u1' }, branch: null } as unknown as StaffContextValue;

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter('/staff/retail')}>
    <StaffContext.Provider value={staff}>
      <InstallPageView way={(query.get('way') ?? 'safari') as InstallWay} onClose={() => undefined} />
    </StaffContext.Provider>
  </RouterContextProvider>,
);

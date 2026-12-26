import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { PlatformLanding, TenantLanding } from '../src/app/landing';
import { NotFound } from '../src/app/not-found';
import { AcceptInvitation } from '../src/areas/auth/accept-invitation';
import { ForgotPassword } from '../src/areas/auth/forgot-password';
import { ResetPassword } from '../src/areas/auth/reset-password';
import { SignIn } from '../src/areas/auth/sign-in';
import { MemberHome } from '../src/areas/member/route';
import { FindSignIn } from '../src/areas/onboarding/find-sign-in';
import { LinkNotFound } from '../src/areas/onboarding/link-not-found';
import { SignUp } from '../src/areas/onboarding/sign-up';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The pages before sign in that public-pages.layout.test.ts lays out in a real browser (issue #1515). ?page= names one (PAGES below),
// ?dark=1 has the dark colours and ?font= scales the root font size. Nothing is fetched and nothing is sent; no token here is a real one.

const query = new URLSearchParams(window.location.search);
document.documentElement.setAttribute('data-theme', query.get('dark') === '1' ? 'dark' : 'light');
document.documentElement.style.fontSize = `${16 * Number(query.get('font') ?? '1')}px`;
onlineManager.setEventListener(() => undefined);

const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
client.setQueryData(['branding'], { display_name: 'Test Traders', modules: ['retail', 'lending'] });

const PAGES: Record<string, { path: string; page: ReactElement }> = {
  'sign-in': { path: '/sign-in', page: <SignIn /> },
  forgot: { path: '/forgot-password', page: <ForgotPassword /> },
  'forgot-sent': { path: '/forgot-password', page: <ForgotPassword initial="sent" /> },
  reset: { path: '/reset-password', page: <ResetPassword token="test" /> },
  'reset-old': { path: '/reset-password', page: <ResetPassword token={null} /> },
  invitation: { path: '/accept-invitation', page: <AcceptInvitation token="test" /> },
  'invitation-old': { path: '/accept-invitation', page: <AcceptInvitation token={null} /> },
  find: { path: '/find-sign-in', page: <FindSignIn /> },
  'sign-up': { path: '/sign-up', page: <SignUp /> },
  welcome: { path: '/', page: <TenantLanding modules={['retail', 'lending']} /> },
  'welcome-shop': { path: '/', page: <TenantLanding modules={['retail']} /> },
  maker: { path: '/', page: <PlatformLanding /> },
  'not-found': { path: '/no-such-page', page: <NotFound /> },
  'link-not-found': { path: '/link-not-found', page: <LinkNotFound name="testtraders" /> },
  member: { path: '/member', page: <MemberHome /> },
};
const { path, page } = PAGES[query.get('page') ?? 'sign-in'] as { path: string; page: ReactElement };

createRoot(document.getElementById('root') as HTMLElement).render(
  <QueryClientProvider client={client}>
    <RouterContextProvider router={layoutRouter(path)}>
      <div className="app-shell"><div className="app-content">{page}</div></div>
    </RouterContextProvider>
  </QueryClientProvider>,
);
